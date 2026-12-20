import { afterEach, beforeEach, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import lockfile from 'proper-lockfile';

let home;
beforeEach(() => { home = fs.mkdtempSync(path.join(os.tmpdir(), 'transcribe-profile-')); });
afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

function cli(args, scenario = {}) {
  const child = spawnSync(process.execPath, ['--preload', './tests/auth-fixture.js', './transcribe.js', ...args, '--json'], {
    encoding: 'utf8', timeout: 5000,
    env: {
      PATH: process.env.PATH, HOME: home, TRANSCRIBE_LOG_DIR: home,
      TEST_AUTH: JSON.stringify({ answers: [], ...scenario }),
      ...(scenario.envKey && { AI_GATEWAY_API_KEY: scenario.envKey }),
      ...(scenario.noHome && { TRANSCRIBE_HOME_ENV: '0' }),
    },
  });
  const output = child.stdout + child.stderr;
  expect(output).not.toContain('do-not-print');
  const data = JSON.parse(child.stdout || child.stderr);
  const failures = { invalid_option: 2, canceled: scenario.exit ?? 130 };
  expect(child.status).toBe(data.ok || data.path ? 0 : failures[data.reason] ?? 1);
  return data;
}

function manual(name, key = 'do-not-print') {
  return cli(['auth', 'login', '--profile', name], { answers: ['manual', key], expected: key });
}

test('setup checks guide new users to login and verify the requested profile', () => {
  const check = args => cli(['doctor', ...args]).checks.find(item => item.name === 'credentials');
  expect(check([]).message).toContain('transcribe auth login');
  expect(cli(['auth', 'status']).message).toContain('transcribe auth login');
  manual('work');
  manual('personal');
  expect(check(['--profile', 'work']).message).toContain('transcribe auth status --profile work');
});

test('a verified profile survives a new process and the index contains no key', () => {
  expect(manual('work')).toMatchObject({ profile: 'work', authenticated: true });
  const files = path.join(home, '.config', 'transcribe');
  expect(fs.readFileSync(path.join(files, 'profiles/work.json'), 'utf8')).not.toContain('do-not-print');
  expect(cli(['auth', 'status'], { expected: 'do-not-print' })).toMatchObject({ profile: 'work', keySource: 'keyring' });
  expect(cli(['doctor'])).toMatchObject({ ok: true, profile: 'work' });
  expect(cli(['auth', 'login', '--profile', 'work'], { answers: ['manual'] }).reason).toBe('profile_exists');
});

test('an unusable optional home file does not block login or exported credentials', () => {
  fs.mkdirSync(path.join(home, '.env.local'));
  expect(cli(['auth', 'status']).reason).toBe('missing_credentials');
  expect(manual('personal').authenticated).toBe(true);
  expect(cli(['auth', 'status'], { expected: 'shell', envKey: 'shell' }).authenticated).toBe(true);
});

test('legacy home credentials warn only when used and can be disabled', () => {
  fs.writeFileSync(path.join(home, '.env.local'), 'AI_GATEWAY_API_KEY=do-not-print\nTRANSCRIBE_PROVIDER=old\n');
  const expected = 'do-not-print';
  const status = cli(['auth', 'status'], { expected });
  expect(status.keySource).toBe('~/.env.local');
  expect(status.warning).toContain('auth login');
  const doctor = cli(['doctor']);
  expect(doctor.ok).toBe(true);
  expect(doctor.checks.find(item => item.name === 'credentials').status).toBe('warn');
  expect(cli(['auth', 'status'], { noHome: true }).reason).toBe('missing_credentials');
  expect(cli(['auth', 'status'], { envKey: 'shell', expected: 'shell' }).warning).toBeUndefined();
  const file = path.join(home, 'old-key.wav');
  expect(spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'anullsrc', '-t', '1', file]).status).toBe(0);
  expect(cli([file], { expected }).results[0].warnings.join(' ')).toContain('~/.env.local');
  expect(cli([file]).results[0].warnings).toEqual([]);
  expect(manual('new').ok).toBe(true);
  expect(cli(['auth', 'status'], { expected }).warning).toBeUndefined();
});

test('explicit profile beats the shell, shell beats a saved default, saved default beats dotenv', () => {
  fs.writeFileSync(path.join(home, '.env.local'), 'AI_GATEWAY_API_KEY=from-file');
  expect(cli(['auth', 'login', '--profile', 'old'], { answers: ['import'], expected: 'from-file' }).ok).toBe(true);
  expect(manual('new').ok).toBe(true);
  const args = ['auth', 'status'];
  expect(cli(args, { expected: 'do-not-print' }).profile).toBe('new');
  expect(cli(args, { envKey: 'shell', expected: 'shell', locked: true }).keySource).toBe('environment');
  expect(cli([...args, '--profile=old'], { envKey: 'shell', expected: 'from-file' }).profile).toBe('old');
  expect(cli([...args, '--profile', 'missing'], { envKey: 'shell' }).reason).toBe('profile_not_found');
  expect(cli(args, { locked: true }).reason).toBe('keyring_unavailable');
});

test('login refuses unattended prompts, invalid names, locked stores and rejected keys', () => {
  const args = ['auth', 'login', '--profile', 'test'];
  expect(cli(args, { headless: true }).reason).toBe('interactive_required');
  expect(manual('../escape').reason).toBe('invalid_profile');
  expect(cli(args, { locked: true, answers: ['manual'] }).reason).toBe('keyring_unavailable');
  expect(cli(args, { answers: ['manual', 'bad'], expected: 'bad', deny: true }).reason).toBe('authentication_failed');
  expect(cli(['auth', 'status', '--profile', 'test']).reason).toBe('profile_not_found');
});

test('only an upload needs the saved key, and a missing profile cannot silently change billing', () => {
  const file = path.join(home, 'test.mp3');
  const audio = spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'anullsrc', '-t', '1', file]);
  expect(audio.status).toBe(0);
  expect(manual('work').ok).toBe(true);
  expect(cli(['--dry-run', file], { locked: true }).ok).toBe(true);
  expect(cli(['--profile', 'missing', file]).reason).toBe('profile_not_found');
  expect(cli([file], { expected: 'do-not-print' }).ok).toBe(true);
  expect(cli([file], { locked: true }).results[0].action).toBe('skip');
  expect(fs.readFileSync(file.replace('.mp3', '.txt'), 'utf8')).toContain('Recorded sentence.');
  for (const name of fs.readdirSync(home).filter(f => f.endsWith('.log'))) {
    expect(fs.readFileSync(path.join(home, name), 'utf8')).not.toContain('do-not-print');
  }
});

const team = { id: 'team_1', slug: 'company' };
const create = ['auth', 'login', '--profile', 'work'];
test.each([
  [[5], 5], [[10], 10], [['custom', '17'], 17], [['unlimited'], 'unlimited'],
])('creates and verifies a dedicated team key with budget %j', (selection, monthlyLimitUsd) => {
  const expected = 'do-not-print';
  const report = cli(create, { answers: ['create', team, ...selection, true], expected });
  expect(report).toMatchObject({ authenticated: true, account: 'tester', team: 'company', profile: 'work' });
  expect(JSON.parse(fs.readFileSync(path.join(home, 'created'), 'utf8')))
    .toEqual({ name: 'transcribe-work', teamId: 'team_1', monthlyLimitUsd });
  expect(cli(['auth', 'status'], { expected })).toEqual(report);
});

test('declined or unsafe setup never creates a Gateway key', () => {
  expect(cli(create, { answers: ['create', team, 5, false] }).reason).toBe('canceled');
  expect(cli(create, { answers: ['create'], locked: true }).reason).toBe('keyring_unavailable');
  expect(fs.existsSync(path.join(home, 'created'))).toBe(false);
});

test('a newly created key can be recovered after verification fails without replacing the working profile', () => {
  expect(manual('old', 'previous').ok).toBe(true);
  const expected = 'do-not-print';
  expect(cli(create, { answers: ['create', team, 5, true], deny: true, expected }).reason).toBe('authentication_failed');
  expect(cli(['auth', 'status'], { expected: 'previous' }).profile).toBe('old');
  expect(cli(['auth', 'status', '--profile', 'work'], { expected }).team).toBe('company');
  expect(cli(create, { answers: ['create'] }).reason).toBe('profile_exists');
});

test('switching verifies before activation and reports an environment override', () => {
  manual('one', 'first');
  manual('two', 'second');
  const select = ['auth', 'switch', '--profile', 'one'];
  expect(cli(select, { expected: 'first', deny: true }).reason).toBe('authentication_failed');
  expect(cli(['auth', 'status'], { expected: 'second' }).profile).toBe('two');
  const report = cli(select, { expected: 'first', envKey: 'external' });
  expect(report.warning).toContain('--profile one');
  expect(cli(['auth', 'status'], { expected: 'first' }).profile).toBe('one');
  expect(cli(['auth', 'login'], { answers: ['saved', 'two'], expected: 'second' }).profile).toBe('two');
});

test('concurrent profile changes keep the selection and preserve newly created keys', () => {
  manual('one', 'first');
  manual('two', 'second');
  const release = lockfile.lockSync(path.join(home, '.config', 'transcribe', 'profiles'));
  const select = ['auth', 'switch', '--profile', 'one'];
  try {
    const saved = cli(create, { answers: ['create', team, 5, true], expected: 'do-not-print' });
    expect(saved.reason).toBe('profile_busy');
    expect(saved.data.remote).toBe('created');
    expect(saved.message).toContain('auth switch --profile work');
    expect(cli(select, { expected: 'first' }).reason).toBe('profile_busy');
    expect(cli(['auth', 'logout', '--profile', 'two'], { answers: [true] }).reason).toBe('profile_busy');
    expect(cli(['auth', 'status'], { expected: 'second' }).profile).toBe('two');
  } finally {
    release();
  }
  expect(cli(['auth', 'status', '--profile', 'work'], { expected: 'do-not-print' }).profile).toBe('work');
  expect(cli(select, { expected: 'first' }).profile).toBe('one');
});

test('revoke reports remote success separately if local cleanup is busy', () => {
  const expected = 'do-not-print';
  cli(create, { answers: ['create', team, 5, true], expected });
  const release = lockfile.lockSync(path.join(home, '.config', 'transcribe', 'profiles'));
  try {
    const report = cli(['auth', 'revoke', '--profile', 'work'], { answers: ['work'] });
    expect(report.reason).toBe('logout_failed');
    expect(report.data.remote).toBe('revoked');
  } finally {
    release();
  }
  expect(cli(['auth', 'logout', '--profile', 'work'], { answers: [true] }).removed).toBe(true);
});

test('switching cannot select a profile removed during verification', () => {
  manual('one', 'first');
  manual('two', 'second');
  const result = cli(['auth', 'switch', '--profile', 'one'], { expected: 'first', removeProfileDuringVerify: 'one' });
  expect(result.reason).toBe('profile_not_found');
  expect(cli(['auth', 'status'], { expected: 'second' }).profile).toBe('two');
});

test('a damaged selection cannot fall through to a different billing key', () => {
  manual('one');
  fs.writeFileSync(path.join(home, '.config', 'transcribe', 'active'), 'null');
  fs.writeFileSync(path.join(home, '.env.local'), 'AI_GATEWAY_API_KEY=from-file');
  expect(cli(['auth', 'status']).reason).toBe('invalid_profile');
});

test('logout removes only the confirmed profile, never the remote key or the shell credential', () => {
  manual('one', 'first');
  manual('two', 'second');
  const logout = ['auth', 'logout'];
  expect(cli(logout, { answers: ['two', false] }).reason).toBe('canceled');
  expect(cli(['auth', 'status'], { expected: 'second' }).profile).toBe('two');
  expect(cli(logout, { answers: ['two', true] })).toMatchObject({ removed: true, revoked: false, profile: 'two' });
  expect(cli(['auth', 'status']).reason).toBe('missing_credentials');
  expect(cli(['auth', 'switch'], { answers: ['one'], expected: 'first' }).profile).toBe('one');
  expect(cli([...logout, '--profile', 'one'], { answers: [true] }).removed).toBe(true);
  expect(fs.readdirSync(home).filter(name => name.startsWith('test-key-'))).toEqual([]);
  expect(cli(logout, { envKey: 'external' }).reason).toBe('profile_not_found');
  expect(cli(['auth', 'status'], { expected: 'external', envKey: 'external' }).keySource).toBe('environment');
});

test('profile management needs a terminal and rejects unsupported flags', () => {
  for (const command of ['login', 'switch', 'logout', 'revoke']) {
    expect(cli(['auth', command], { headless: true }).reason).toBe('interactive_required');
    expect(cli(['auth', command, '--force']).reason).toBe('invalid_option');
    expect(cli(['auth', command, '--help']).path).toBe('transcribe auth ' + command);
  }
});

test('revocation rejects imported keys and cannot target an environment key', () => {
  manual('mine');
  expect(cli(['auth', 'revoke', '--profile', 'mine'], { envKey: 'external' }).reason).toBe('unmanaged_key');
  expect(fs.existsSync(path.join(home, 'revoked'))).toBe(false);
});

test('revocation requires matching identity, team, typed confirmation and a positive Vercel receipt', () => {
  const expected = 'do-not-print';
  const args = ['auth', 'revoke', '--profile', 'work'];
  cli(create, { answers: ['create', team, 5, true], expected });
  expect(cli(args, { user: 'other' }).reason).toBe('account_mismatch');
  expect(cli(args, { team: 'team_2' }).reason).toBe('account_mismatch');
  expect(cli(args, { answers: ['wrong'] }).reason).toBe('canceled');
  expect(cli([...args, '--yes']).reason).toBe('invalid_option');
  expect(fs.existsSync(path.join(home, 'revoked'))).toBe(false);
  expect(cli(args, { answers: ['work'], failedRevoke: true }).reason).toBe('unknown_outcome');
  expect(cli(['auth', 'status'], { expected }).profile).toBe('work');
  expect(cli(args, { answers: ['work'], envKey: 'external' })).toMatchObject({ removed: true, revoked: true });
  expect(JSON.parse(fs.readFileSync(path.join(home, 'revoked'), 'utf8'))).toEqual({ teamId: team.id, id: 'key_1' });
  expect(cli(['auth', 'status', '--profile', 'work']).reason).toBe('profile_not_found');
});

test.each([['SIGTERM', 143], ['SIGHUP', 129], ['SIGINT', 130]])('preserves %s while a prompt is open', (interrupt, exit) => {
  const result = cli(['auth', 'login'], { interrupt, exit });
  expect(result.reason).toBe('canceled');
  expect(fs.existsSync(path.join(home, '.config', 'transcribe'))).toBe(false);
  expect(fs.existsSync(path.join(home, 'created'))).toBe(false);
});

test('cancellation during verification records the remote creation and the saved profile', () => {
  const expected = 'do-not-print';
  const report = cli(create, { answers: ['create', team, 5, true], expected, cancelVerify: true, exit: 143 });
  expect(report.data.remote).toBe('created');
  expect(report.message).toContain('auth status --profile work');
  expect(cli(['auth', 'status', '--profile', 'work'], { expected }).authenticated).toBe(true);
});
