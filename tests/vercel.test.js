import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createGatewayKey, revokeGatewayKey, vercelAccount } from '../vercel.js';

let home;
const env = { ...process.env };
const key = { teamId: 'team_1', name: "My key '$USER' & %PATH%", monthlyLimitUsd: 5 };
const created = { apiKey: { id: 'key_1' }, apiKeyString: 'vck_fake' };
const account = { username: 'alex', teams: [{ id: 'team_1', slug: 'company' }] };

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'mock vercel-'));
  Object.assign(process.env, {
    HOME: home, PATH: home, AI_GATEWAY_API_KEY: 'private', VERCEL_TOKEN: 'private', VERCEL_ORG_ID: 'other',
  });
});

afterEach(() => {
  for (const name of ['HOME', 'PATH', 'AI_GATEWAY_API_KEY', 'VERCEL_TOKEN', 'VERCEL_ORG_ID']) {
    if (name in env) process.env[name] = env[name];
    else delete process.env[name];
  }
  rmSync(home, { recursive: true, force: true });
});

function mock(...responses) {
  const windows = process.platform === 'win32';
  if (windows) {
    writeFileSync(join(home, 'vercel.cmd'), `@echo off\r\n"${process.execPath}" "%~dp0vercel.js" %*\r\n`);
  }
  writeFileSync(join(home, windows ? 'vercel.js' : 'vercel'), `#!${process.execPath}
    import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
    const argv = process.argv.slice(2);
    const path = process.env.HOME + '/calls';
    const index = existsSync(path) ? readFileSync(path, 'utf8').trim().split('\\n').length : 0;
    const input = argv.includes('--input') ? JSON.parse(readFileSync(0, 'utf8')) : undefined;
    const { VERCEL_TOKEN, AI_GATEWAY_API_KEY, VERCEL_ORG_ID } = process.env;
    appendFileSync(path, JSON.stringify({ argv, input, VERCEL_TOKEN, AI_GATEWAY_API_KEY, VERCEL_ORG_ID }) + '\\n');
    const [status, data, stderr] = ${JSON.stringify(responses)}[index] ?? [3];
    if (status === 'hold') {
      writeFileSync(process.env.HOME + '/holding', '');
      await Bun.sleep(30000);
    }
    if (data) console.log(typeof data === 'string' ? data : JSON.stringify(data));
    if (stderr) console.error(stderr);
    process.exitCode = status;
  `, { mode: 0o700 });
  return () => readFileSync(join(home, 'calls'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
}

const flags = ['--non-interactive', '--no-retry'];
const whoami = { argv: ['whoami', '--json', ...flags] };

test('reuses the current session, omitting personal data and unrelated environment variables', async () => {
  const calls = mock([0, { ...account, email: 'private', teams: [{ ...account.teams[0], role: 'OWNER' }] }]);
  expect(await vercelAccount()).toEqual(account);
  expect(calls()).toEqual([whoami]);
});

test('logs in once only when logged out and reads the new session', async () => {
  const calls = mock([1, { loggedIn: false }], [0], [0, account]);
  expect(await vercelAccount()).toEqual(account);
  expect(calls()).toEqual([whoami, { argv: ['login'] }, whoami]);
});

test('an incomplete team list fails closed without starting login', async () => {
  const calls = mock([0, { username: 'alex', teams: null }]);
  await expect(vercelAccount()).rejects.toMatchObject({ reason: 'invalid_response' });
  expect(calls()).toEqual([whoami]);
});

test('login cannot loop if the next check still lacks a session', async () => {
  const calls = mock([1, { reason: 'login_required' }], [0], [1, { loggedIn: false }]);
  await expect(vercelAccount()).rejects.toMatchObject({ reason: 'invalid_response' });
  expect(calls()).toEqual([whoami, { argv: ['login'] }, whoami]);
});

test('a failed account lookup never starts login or exposes diagnostics', async () => {
  const calls = mock([1, 'vck_stdout', 'vck_stderr']);
  const error = await vercelAccount().catch(err => err);
  expect(error.reason).toBe('vercel_account_failed');
  expect(error.stack + JSON.stringify(error)).not.toContain('vck_');
  expect(calls()).toEqual([whoami]);
});

test('reports an absent CLI', async () => {
  await expect(vercelAccount()).rejects.toMatchObject({ reason: 'vercel_unavailable' });
});

test('creates scoped keys via JSON stdin and omits unlimited quota', async () => {
  const calls = mock([0, created], [0, created]);
  const argv = ['api', '/v1/api-keys', '--method', 'POST', '--scope', key.teamId, '--query', 'teamId=' + key.teamId, '--input', '-', '--raw', ...flags];
  const input = { purpose: 'ai-gateway', name: key.name };
  expect(await createGatewayKey(key)).toEqual({ id: 'key_1', secret: 'vck_fake' });
  await createGatewayKey({ ...key, monthlyLimitUsd: 'unlimited' });
  expect(calls()).toEqual([
    { argv, input: { ...input, aiGatewayQuota: { limitAmount: 5, refreshPeriod: 'monthly' } } },
    { argv, input },
  ]);
});

test('ambiguous creation results never leak output or trigger a retry', async () => {
  const replies = [
    [0, { apiKeyString: 'vck_secret' }],
    [1, created, 'vck_stderr'],
    [0, { ...created, apiKey: { id: 'key_1', teamId: 'wrong' } }],
    [0, { ...created, apiKey: { id: 'key_1', teamId: null } }],
  ];
  const calls = mock(...replies);
  for (let index = 1; index <= replies.length; index++) {
    const error = await createGatewayKey(key).catch(err => err);
    expect(error.reason).toBe('unknown_outcome');
    expect(error.stack + JSON.stringify(error)).not.toContain('vck_');
    expect(calls()).toHaveLength(index);
  }
});

test('rejects credentials, option-like IDs, missing budgets and canceled requests before launching', async () => {
  await expect(revokeGatewayKey({ teamId: key.teamId, id: 'vck_fake' })).rejects.toMatchObject({ reason: 'invalid_request' });
  await expect(createGatewayKey({ ...key, teamId: 'vck_fake' })).rejects.toMatchObject({ reason: 'invalid_request' });
  await expect(createGatewayKey({ ...key, teamId: '--help' })).rejects.toMatchObject({ reason: 'invalid_request' });
  await expect(createGatewayKey({ ...key, teamId: 'team_1&whoami' })).rejects.toMatchObject({ reason: 'invalid_request' });
  await expect(createGatewayKey({ ...key, monthlyLimitUsd: undefined })).rejects.toMatchObject({ reason: 'invalid_request' });
  await expect(createGatewayKey(key, AbortSignal.abort())).rejects.toMatchObject({ name: 'AbortError' });
});

async function cancelWhenHolding(control) {
  for (let i = 0; i < 200 && !await Bun.file(join(home, 'holding')).exists(); i++) await Bun.sleep(10);
  control.abort(Object.assign(new Error('Stopped'), { reason: 'canceled', remote: 'none' }));
}

test('an interrupted login stops without checking the account again', async () => {
  const calls = mock([1, { loggedIn: false }], ['hold']);
  const control = new AbortController();
  const pending = vercelAccount(control.signal).catch(error => error);
  await cancelWhenHolding(control);
  expect(await pending).toMatchObject({ reason: 'canceled', remote: 'none' });
  expect(calls()).toEqual([whoami, { argv: ['login'] }]);
});

test('an interrupted key change reports an unknown outcome without retrying', async () => {
  const calls = mock(['hold']);
  const control = new AbortController();
  const pending = createGatewayKey(key, control.signal).catch(error => error);
  await cancelWhenHolding(control);
  expect(await pending).toMatchObject({ reason: 'canceled', remote: 'unknown' });
  expect(calls()).toHaveLength(1);
});

test('revokes only the confirmed key and checks the ID in the receipt', async () => {
  const calls = mock([0, { id: 'key_1', removed: true }], [0, { id: 'other', removed: true }]);
  const target = { teamId: key.teamId, id: 'key_1' };
  await revokeGatewayKey(target);
  expect(calls()).toEqual([{ argv: [
    'ai-gateway', 'api-keys', 'revoke', target.id, '--scope', target.teamId, '--confirm-name', target.id, '--json', ...flags,
  ] }]);
  await expect(revokeGatewayKey(target)).rejects.toMatchObject({ reason: 'unknown_outcome' });
  expect(calls()).toHaveLength(2);
});
