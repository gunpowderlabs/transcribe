import { mock } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';

const scenario = JSON.parse(process.env.TEST_AUTH);
for (const stream of [process.stdin, process.stderr]) {
  Object.defineProperty(stream, 'isTTY', { value: !scenario.headless });
}

const answer = (_, context) => {
  if (scenario.interrupt) {
    return new Promise((resolve, reject) => {
      context.signal.addEventListener('abort', () => reject(Object.assign(new Error(), { name: 'AbortPromptError' })));
      process.kill(process.pid, scenario.interrupt);
    });
  }
  if (!scenario.answers.length) throw new Error('Unexpected prompt');
  return scenario.answers.shift();
};
mock.module('@inquirer/prompts', () => ({
  input: answer, password: answer, select: answer, confirm: answer,
}));

mock.module('@napi-rs/keyring', () => ({
  Entry: class {
    constructor(service, id) {
      if (scenario.locked) throw new Error('do-not-print');
      this.file = path.join(process.env.HOME, 'test-key-' + id);
    }
    getPassword() {
      return fs.existsSync(this.file) ? fs.readFileSync(this.file, 'utf8') : null;
    }
    setPassword(value) { fs.writeFileSync(this.file, value); }
    deleteCredential() { fs.unlinkSync(this.file); return true; }
  },
}));

globalThis.fetch = async (url, request) => {
  if (!scenario.expected || request.headers.Authorization !== 'Bearer ' + scenario.expected) process.exit(87);
  if (scenario.removeProfileDuringVerify) {
    fs.unlinkSync(path.join(process.env.HOME, '.config', 'transcribe', 'profiles', scenario.removeProfileDuringVerify + '.json'));
  }
  if (scenario.cancelVerify) {
    return new Promise((resolve, reject) => {
      request.signal.addEventListener('abort', () => reject(request.signal.reason));
      process.kill(process.pid, 'SIGTERM');
    });
  }
  if (scenario.deny) return new Response('denied', { status: 401 });
  if (url.endsWith('/credits')) return Response.json({ balance: 0 });
  return Response.json({ text: 'Recorded sentence.', durationInSeconds: 1 });
};

mock.module('../vercel.js', () => ({
  vercelAccount: async () => ({ username: scenario.user ?? 'tester', teams: [{ id: scenario.team ?? 'team_1', slug: 'company' }] }),
  revokeGatewayKey: async ({ teamId, id }) => {
    if (scenario.failedRevoke) throw Object.assign(new Error('Failed'), { reason: 'unknown_outcome' });
    fs.writeFileSync(path.join(process.env.HOME, 'revoked'), JSON.stringify({ teamId, id }), { flag: 'wx' });
  },
  createGatewayKey: async options => {
    fs.writeFileSync(path.join(process.env.HOME, 'created'), JSON.stringify(options), { flag: 'wx' });
    return { id: 'key_1', secret: 'do-not-print' };
  },
}));
