import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import spawn from 'cross-spawn';
import { failure } from './errors.js';

function start(args, signal) {
  signal?.throwIfAborted();
  const env = { NO_COLOR: '1', VERCEL_TELEMETRY_DISABLED: '1' };
  for (const key of ['HOME', 'PATH', 'PATHEXT', 'TERM', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME', 'USERPROFILE', 'LOCALAPPDATA', 'APPDATA', 'SystemRoot']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  const interactive = args[0] === 'login';
  const detached = !interactive && process.platform !== 'win32';
  const child = spawn('vercel', args, {
    env, cwd: env.HOME ?? env.USERPROFILE, detached, stdio: interactive ? ['inherit', 2, 2] : 'pipe',
  });
  const stop = () => {
    if (!child.pid || child.exitCode !== null) return;
    if (process.platform === 'win32' && env.SystemRoot) {
      // npm's .cmd shim launches Node as a grandchild. Stop both before the shim exits.
      const taskkill = join(env.SystemRoot, 'System32', 'taskkill.exe');
      const result = spawnSync(taskkill, ['/pid', String(child.pid), '/t', '/f'], {
        env, stdio: 'ignore', windowsHide: true, timeout: 5000,
      });
      if (result.status === 0) return;
    }
    if (detached) {
      try { return process.kill(-child.pid, 'SIGKILL'); } catch {}
    }
    child.kill(interactive ? 'SIGTERM' : 'SIGKILL');
  };
  const timeout = interactive ? undefined : setTimeout(stop, 30_000);
  signal?.addEventListener('abort', stop, { once: true });
  child.once('close', () => {
    clearTimeout(timeout);
    signal?.removeEventListener('abort', stop);
  });
  return child;
}

function unavailable() {
  return failure('vercel_unavailable', 'Install the Vercel CLI with npm install -g vercel or choose manual key entry.');
}

function uncertain() {
  return failure('unknown_outcome', 'Could not confirm the key change. Check the AI Gateway keys in your Vercel dashboard before retrying.');
}

function parse(text) {
  try { return JSON.parse(text); } catch { return null; }
}

async function machine(args, signal, input) {
  const account = args[0] === 'whoami';
  const child = start([...args, '--non-interactive', '--no-retry'], signal);
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', text => { stdout += text; });
  child.stderr.setEncoding('utf8').on('data', text => { stderr += text; });
  child.stdin.on('error', () => {});
  child.stdin.end(input && JSON.stringify(input));
  const code = await new Promise((resolve, reject) => {
    child.once('error', () => reject(unavailable()));
    child.once('close', resolve);
  });
  if (signal?.aborted) {
    if (!account) {
      signal.reason.remote = 'unknown';
      signal.reason.message = 'Canceled. Check the AI Gateway key list before retrying.';
    }
    throw signal.reason;
  }
  const data = parse(stdout);
  if (account && (data?.loggedIn === false || data?.reason === 'login_required' ||
      (code && parse(stderr)?.reason === 'login_required'))) return null;
  if (code === 0 && data && !data.error) return data;
  if (!account) throw uncertain();
  throw failure('vercel_account_failed', 'Could not read your Vercel account. Check vercel whoami.');
}

function login(signal) {
  return new Promise((resolve, reject) => {
    const child = start(['login'], signal);
    child.on('error', () => reject(signal?.aborted ? signal.reason : unavailable()));
    child.on('close', code => {
      if (signal?.aborted) return reject(signal.reason);
      if (code === 0) return resolve();
      reject(failure('vercel_login_failed', 'Vercel login did not complete.'));
    });
  });
}

function identifier(value) {
  return typeof value === 'string' && /^[a-z0-9][a-z0-9_.-]*$/i.test(value) && !value.startsWith('vck_');
}

/** Reuse the Vercel session, offering login only for a missing session. */
export async function vercelAccount(signal) {
  const args = ['whoami', '--json'];
  let account = await machine(args, signal);
  if (!account) {
    await login(signal);
    account = await machine(args, signal);
  }
  const { username, teams } = account ?? {};
  if (!identifier(username) || !Array.isArray(teams) || teams.some(team => !identifier(team?.id) || !identifier(team?.slug))) {
    throw failure('invalid_response', 'Could not read Vercel account and team information. Check vercel whoami.');
  }
  return { username, teams: teams.map(({ id, slug }) => ({ id, slug })) };
}

/** Omit aiGatewayQuota only when the user explicitly chooses no per-key limit. */
export async function createGatewayKey({ teamId, name, monthlyLimitUsd }, signal) {
  if (!identifier(teamId) || typeof name !== 'string' || !name.trim() ||
      (monthlyLimitUsd !== 'unlimited' && (!Number.isSafeInteger(monthlyLimitUsd) || monthlyLimitUsd < 1))) {
    throw failure('invalid_request', 'Provide a team, key name and positive whole-dollar budget or unlimited.');
  }
  const input = { purpose: 'ai-gateway', name };
  if (monthlyLimitUsd !== 'unlimited') input.aiGatewayQuota = { limitAmount: monthlyLimitUsd, refreshPeriod: 'monthly' };
  const { apiKey, apiKeyString } = await machine([
    'api', '/v1/api-keys', '--method', 'POST', '--scope', teamId, '--query', `teamId=${teamId}`, '--input', '-', '--raw',
  ], signal, input);
  if (!identifier(apiKey?.id) || ('teamId' in apiKey && apiKey.teamId !== teamId) ||
      typeof apiKeyString !== 'string' || !/^\S+$/.test(apiKeyString) || apiKey.id === apiKeyString) {
    throw uncertain();
  }
  return { id: apiKey.id, secret: apiKeyString };
}

/** Require the caller to obtain confirmation before passing a key ID to Vercel. */
export async function revokeGatewayKey({ teamId, id }, signal) {
  if (!identifier(teamId) || !identifier(id)) throw failure('invalid_request', 'Invalid Vercel team or Gateway key ID.');
  const result = await machine([
    'ai-gateway', 'api-keys', 'revoke', id, '--scope', teamId, '--confirm-name', id, '--json',
  ], signal);
  if (result.id !== id || result.removed !== true) throw uncertain();
}
