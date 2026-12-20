import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { DEFAULT_PROVIDER } from './lib.js';
import { GATEWAY_MODEL } from './gateway.js';

const run = promisify(execFile);

async function checkTool(name, signal) {
  const node = name === 'node';
  try {
    const { stdout } = await run(name, [node ? '--version' : '-version'], {
      signal, timeout: 5000, env: { PATH: process.env.PATH },
    });
    if (node) {
      const [, major, minor] = /^v(\d+)\.(\d+)\./.exec(stdout) ?? [];
      if (Number(major) >= 22 || (major === '20' && Number(minor) >= 3)) {
        return { name, status: 'pass', message: `Node.js ${major}.${minor}` };
      }
    } else if (stdout.startsWith(name + ' version ')) {
      return { name, status: 'pass', message: 'Available on PATH.' };
    }
  } catch {
    signal.throwIfAborted();
  }
  const pkg = node ? 'Node.js 22 or newer' : 'FFmpeg with ffprobe';
  return { name, status: 'fail', message: `Install ${pkg} and check PATH.` };
}

function checkLogs(dir) {
  let target = path.resolve(dir);
  while (!fs.existsSync(target) && path.dirname(target) !== target) target = path.dirname(target);
  try {
    fs.accessSync(target, fs.constants.W_OK | fs.constants.X_OK);
    if (fs.statSync(target).isDirectory()) return { name: 'logs', status: 'pass', message: 'Writable directory or parent.' };
  } catch {
    // Logging is optional for a successful transcription.
  }
  return { name: 'logs', status: 'warn', message: 'Set TRANSCRIBE_LOG_DIR to a writable directory.' };
}

export async function doctor(root, { keySource, secret, profile }, signal) {
  const checks = await Promise.all(['node', 'ffmpeg', 'ffprobe'].map(name => checkTool(name, signal)));
  const provider = (process.env.TRANSCRIBE_PROVIDER || DEFAULT_PROVIDER).trim().toLowerCase();
  checks.push(provider === DEFAULT_PROVIDER
    ? { name: 'provider', status: 'pass', message: `Vercel AI Gateway · ${GATEWAY_MODEL}` }
    : { name: 'provider', status: 'fail', message: 'Unset TRANSCRIBE_PROVIDER or set it to gateway.' });
  checks.push(secret?.trim()
    ? { name: 'credentials', status: 'pass', message: `Gateway key present in ${profile ? 'profile ' + profile : keySource}. Verify with transcribe auth status${profile ? ' --profile ' + profile : ''}.` }
    : { name: 'credentials', status: 'fail', message: 'Run transcribe auth login or set AI_GATEWAY_API_KEY for uploads.' });
  checks.push(checkLogs(process.env.TRANSCRIBE_LOG_DIR || path.join(root, 'logs')));
  const ok = checks.every(check => check.status !== 'fail');
  return { ok, status: ok ? 'ok' : 'action_required', keySource, profile, checks };
}
