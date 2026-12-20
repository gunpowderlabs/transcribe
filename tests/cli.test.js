import { describe, test, expect, beforeAll, afterAll } from 'bun:test';
import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLI_PATH = path.join(__dirname, '..', 'transcribe.js');
const PACKAGE_JSON = JSON.parse(
  fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8')
);

let tmpDir;
let audio;

beforeAll(() => {
  const made = spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'anullsrc', '-t', '2', '-f', 'mp3', 'pipe:1']);
  expect(made.status).toBe(0);
  audio = made.stdout;
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'transcribe-cli-test-'));
});

afterAll(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function runCli(args = [], { env = {}, preload } = {}) {
  const bunArgs = preload ? ['--preload', preload] : [];
  return spawnSync(process.execPath, [...bunArgs, CLI_PATH, ...args], {
    encoding: 'utf8',
    env: {
      ...process.env,
      AI_GATEWAY_API_KEY: '',
      TRANSCRIBE_LOG_DIR: path.join(tmpDir, 'logs'),
      TRANSCRIBE_PROVIDER: '',
      TRANSCRIBE_COMPAT: '',
      // Force chalk to emit no color so we can match plain strings.
      FORCE_COLOR: '0',
      NO_COLOR: '1',
      ...env,
    },
  });
}

describe('CLI argument handling', () => {
  test('prints the package version for --version', () => {
    const result = runCli(['--version']);
    expect(result.status).toBe(0);
    expect(result.stdout.trim()).toBe(PACKAGE_JSON.version);
    expect(result.stderr).toBe('');
  });

  test('exits with code 2 and prints usage when given no arguments', () => {
    const result = runCli([]);
    expect(result.status).toBe(2);
    const out = result.stdout + result.stderr;
    expect(out).toContain('Please provide at least one file path');
    expect(out).toContain('Usage:');
    expect(out).toContain('--provider');
    expect(out).toContain('--speakers');
    expect(out).toContain('--no-raw-json');
    expect(out).toContain('--version');
  });

  test('exits with code 2 when only --speakers is provided', () => {
    const result = runCli(['--speakers']);
    expect(result.status).toBe(2);
    const out = result.stdout + result.stderr;
    expect(out).toContain('Please provide at least one file path');
  });

  test('defaults to Gateway and exits with code 1 when no files match', () => {
    const pattern = path.join(tmpDir, 'definitely-not-here-*.mp3');
    const result = runCli([pattern]);
    expect(result.status).toBe(1);
    const out = result.stdout + result.stderr;
    expect(result.stdout).toBe('');
    expect(out).toContain('No matching files found');
  });

  test('rejects Deepgram before checking for matching files', () => {
    const result = runCli(['--provider', 'deepgram', 'missing.mp3']);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('Unsupported provider "deepgram"');
  });

  test('rejects an AssemblyAI alias in --provider=value', () => {
    const result = runCli(['--provider=assemblyai', 'missing.mp3']);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('Unsupported provider "assemblyai"');
  });

  test('rejects disabled providers set through the environment', () => {
    const result = runCli(['missing.mp3'], { env: { TRANSCRIBE_PROVIDER: 'assembly' } });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('Unsupported provider "assembly"');
  });

  test('accepts an explicit Gateway flag over an old provider setting', () => {
    const pattern = path.join(tmpDir, 'definitely-not-here-override-*.mp3');
    const result = runCli(['--provider', 'gateway', pattern], {
      env: { TRANSCRIBE_PROVIDER: 'deepgram' },
    });
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('No matching files found');
  });

  test('exits with code 2 for an unsupported provider', () => {
    const result = runCli(['--provider', 'unknown', 'file.mp3']);
    expect(result.status).toBe(2);
    const out = result.stdout + result.stderr;
    expect(out).toContain('Unsupported provider');
    expect(out).toContain('--provider gateway');
  });

  test('requires Gateway credentials before processing a new recording', () => {
    const inputPath = path.join(tmpDir, 'needs-gateway-key.mp3');
    fs.writeFileSync(inputPath, audio);

    const result = runCli(['--speakers', inputPath]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Missing Vercel AI Gateway API key');
    expect(fs.existsSync(path.join(tmpDir, 'needs-gateway-key.txt'))).toBe(false);
  });

  test.each([
    ['default', [], 'word'],
    ['opt-out', ['--no-raw-json'], 'segment'],
    ['explicit', ['--raw-json'], 'word'],
  ])('Gateway timestamp and output behavior for %s', (name, flags, timestamps) => {
    const base = path.join(tmpDir, name);
    const inputPath = base + '.mp3';
    const preload = base + '-gateway.js';
    const response = {
      text: 'Test transcript',
      durationInSeconds: 2,
      providerMetadata: {
        azure: { phrases: [{ speaker: 1, text: 'Test transcript' }] },
      },
    };
    fs.writeFileSync(inputPath, audio);
    fs.writeFileSync(preload, `
      globalThis.fetch = async (url, request) => {
        if (url !== 'https://ai-gateway.vercel.sh/v4/ai/transcription-model' ||
            request.headers['ai-model-id'] !== 'microsoft/mai-transcribe-2.5') {
          throw new Error('Unexpected default transcription endpoint or model');
        }
        const options = JSON.parse(request.body).providerOptions.azure;
        if (options.timestamps !== '${timestamps}' || !options.diarization.enabled) {
          throw new Error('Unexpected timestamp or speaker options');
        }
        return Response.json(${JSON.stringify(response)});
      };
    `);

    const result = runCli(['--speakers', ...flags, inputPath], {
      preload,
      env: { AI_GATEWAY_API_KEY: 'test-gateway-key' },
    });

    expect(result.status).toBe(0);
    expect(result.stdout + result.stderr).not.toContain('To assign speaker names');
    expect(fs.readFileSync(base + '.txt', 'utf8')).toBe('Speaker 1: Test transcript');
    const rawPath = base + '.transcript.raw.json';
    if (timestamps === 'word') {
      expect(JSON.parse(fs.readFileSync(rawPath, 'utf8'))).toEqual(response);
    } else {
      expect(fs.existsSync(rawPath)).toBe(false);
    }
  });

  test('skips existing text without requesting missing JSON', () => {
    const base = path.join(tmpDir, 'existing');
    fs.writeFileSync(base + '.mp3', 'test audio');
    fs.writeFileSync(base + '.txt', 'Existing text');
    expect(runCli([base + '.mp3']).status).toBe(0);
    expect(fs.readFileSync(base + '.txt', 'utf8')).toBe('Existing text');
    expect(fs.existsSync(base + '.transcript.raw.json')).toBe(false);
  });
});

function recording(name) {
  const file = path.join(tmpDir, name);
  fs.writeFileSync(file, audio);
  return file;
}

const sample = {
  text: 'Ready?',
  durationInSeconds: 2,
  providerMetadata: {
    gateway: { routing: { canonicalSlug: 'microsoft/mai-transcribe-2.5' } },
    azure: { phrases: [{
      speaker: 1, text: 'Ready?', offsetMilliseconds: 250, durationMilliseconds: 700,
      words: [{ text: 'Ready?', offsetMilliseconds: 250, durationMilliseconds: 700 }],
    }] },
  },
};

function gateway(response = sample) {
  const preload = path.join(tmpDir, 'gateway.js');
  fs.writeFileSync(preload, `globalThis.fetch = async () => Response.json(${JSON.stringify(response)});`);
  return { preload, env: { AI_GATEWAY_API_KEY: 'mock' } };
}

test('rejects an empty response without leaving a successful text file', () => {
  const result = runCli([recording('empty.mp3')], gateway({ text: '  ' }));
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('No speech');
  expect(fs.existsSync(path.join(tmpDir, 'empty.txt'))).toBe(false);
});

test('warns about missing word timestamps and forwards provider warnings', () => {
  const result = runCli([recording('untimed.mp3')], gateway({
    text: 'Hello', warnings: [{ message: 'Check input' }],
  }));
  expect(result.status).toBe(0);
  expect(result.stdout + result.stderr).toContain('word timestamps');
  expect(result.stdout + result.stderr).toContain('Check input');
});

test('rejects output collisions before transcribing the batch', () => {
  const paths = [recording('same.mp3'), recording('same.wav')];
  const result = runCli(paths, gateway());
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('collision');
  expect(fs.existsSync(path.join(tmpDir, 'same.txt'))).toBe(false);
});

test('does not skip empty text or overwrite raw files without text', () => {
  fs.writeFileSync(path.join(tmpDir, 'zero.txt'), '  ');
  expect(runCli([recording('zero.mp3')], gateway()).status).toBe(1);
  const raw = path.join(tmpDir, 'old.transcript.raw.json');
  fs.writeFileSync(raw, 'invalid');
  expect(runCli([recording('old.mp3')], gateway()).status).toBe(1);
  expect(fs.readFileSync(raw, 'utf8')).toBe('invalid');
});

test('detects ambiguous transcript ownership across separate runs', () => {
  expect(runCli([recording('twins.wav')], gateway()).status).toBe(0);
  const result = runCli([recording('twins.mp3')], gateway());
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('collision');
});

test('recovers speaker text from saved JSON offline without changing the response', () => {
  const raw = path.join(tmpDir, 'recover.transcript.raw.json');
  fs.writeFileSync(raw, JSON.stringify(sample));
  const result = runCli(['--speakers', recording('recover.mp3')]);
  expect(result.status).toBe(0);
  expect(fs.readFileSync(path.join(tmpDir, 'recover.txt'), 'utf8')).toBe('Speaker 1: Ready?');
  expect(fs.readFileSync(raw, 'utf8')).toBe(JSON.stringify(sample));
});

test('renders an explicit raw response without the original media', () => {
  const raw = path.join(tmpDir, 'archived.transcript.raw.json');
  fs.writeFileSync(raw, JSON.stringify(sample));
  expect(runCli([raw]).status).toBe(0);
  expect(fs.readFileSync(path.join(tmpDir, 'archived.txt'), 'utf8')).toBe('Ready?');
});

test.each([[429, 1, 1], [503, 1, 1], [401, 1, 1], [502, 1, 1]])(
  'handles HTTP %i with bounded retries', (status, exit, attempts) => {
    const count = path.join(tmpDir, `attempts-${status}`);
    const preload = count + '.js';
    fs.writeFileSync(preload, `
      import fs from 'node:fs';
      let n = 0;
      globalThis.fetch = async () => {
        fs.writeFileSync(${JSON.stringify(count)}, String(++n));
        if (n === 1 || ${status} === 502) return new Response('error', {
          status: ${status}, headers: { 'Retry-After': '0' },
        });
        return Response.json(${JSON.stringify(sample)});
      };
    `);
    const result = runCli([recording(`retry-${status}.mp3`)], {
      preload, env: { AI_GATEWAY_API_KEY: 'test' },
    });
    expect(result.status).toBe(exit);
    expect(Number(fs.readFileSync(count, 'utf8'))).toBe(attempts);
  }
);

test('splits a rejected recording, retains raw parts and isolates speaker identities', () => {
  const file = path.join(tmpDir, 'long.wav');
  const made = spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'anullsrc', '-t', '4', file]);
  expect(made.status).toBe(0);
  const preload = path.join(tmpDir, 'large.js');
  fs.writeFileSync(preload, `
    let calls = 0;
    globalThis.fetch = async (_, req) => {
      if (!calls++) return new Response('large', { status: 413 });
      if (JSON.parse(req.body).mediaType !== 'audio/mpeg') throw new Error('Expected MP3');
      return Response.json(${JSON.stringify(sample)});
    };
  `);
  const result = runCli(['--speakers', file], { preload, env: { AI_GATEWAY_API_KEY: 'test' } });
  expect(result.status).toBe(0);
  const base = path.join(tmpDir, 'long');
  const data = JSON.parse(fs.readFileSync(base + '.transcript.raw.json', 'utf8'));
  expect(data.chunks.map(c => c.offsetMilliseconds)).toEqual([0, 2000]);
  expect(data.chunks[1].response).toEqual(sample);
  const text = fs.readFileSync(base + '.txt', 'utf8');
  expect(text).toContain('Speaker 1.1: Ready?');
  expect(text).toContain('Speaker 2.1: Ready?');
  fs.unlinkSync(base + '.txt');
  expect(runCli(['--speakers', file]).status).toBe(0);
  expect(fs.readFileSync(base + '.txt', 'utf8')).toBe(text);
});

test('warns when the reported duration does not cover the audio', () => {
  const file = path.join(tmpDir, 'coverage.wav');
  const made = spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'anullsrc', '-t', '10', file]);
  expect(made.status).toBe(0);
  const result = runCli([file], gateway());
  expect(result.status).toBe(0);
  expect(result.stderr).toContain('Check coverage');
});

test('writes under the output directory and guards repeated names', () => {
  const out = path.join(tmpDir, 'other', 'dest');
  const input = recording('target.mp3');
  const args = ['--output-dir', out, input];
  expect(runCli(args, gateway()).status).toBe(0);
  expect(fs.existsSync(path.join(tmpDir, 'target.txt'))).toBe(false);
  expect(fs.readFileSync(path.join(out, 'target.txt'), 'utf8')).toBe('Ready?');
  expect(runCli(args).status).toBe(0);
  const other = path.join(tmpDir, 'elsewhere');
  fs.mkdirSync(other);
  const conflict = runCli(['--output-dir', out, recording('elsewhere/target.mp3')], gateway());
  expect(conflict.status).toBe(1);
  expect(conflict.stderr).toContain('collision');
});

test('renders a saved response to another directory offline', () => {
  const dest = path.join(tmpDir, 'recovered');
  const raw = path.join(tmpDir, 'saved.transcript.raw.json');
  fs.writeFileSync(raw, JSON.stringify(sample));
  expect(runCli([raw, '--output-dir', dest]).status).toBe(0);
  expect(fs.readFileSync(path.join(dest, 'saved.txt'), 'utf8')).toBe('Ready?');
});

test('force replaces prior transcripts only after a successful request', () => {
  const input = recording('replace.mp3');
  const txt = path.join(tmpDir, 'replace.txt');
  const raw = path.join(tmpDir, 'replace.transcript.raw.json');
  fs.writeFileSync(txt, 'prior');
  fs.writeFileSync(raw, 'prior response');
  expect(runCli(['--force', input], gateway({ text: '' })).status).toBe(1);
  expect(fs.readFileSync(txt, 'utf8')).toBe('prior');
  expect(fs.readFileSync(raw, 'utf8')).toBe('prior response');
  expect(runCli(['--force', input], gateway()).status).toBe(0);
  expect(fs.readFileSync(txt, 'utf8')).toBe('Ready?');
  expect(JSON.parse(fs.readFileSync(raw, 'utf8'))).toEqual(sample);
  expect(runCli(['--force', raw]).status).toBe(0);
});

test('force never overwrites input or allows multiple files per target', () => {
  const file = recording('source.txt');
  expect(runCli(['--force', file], gateway()).status).toBe(1);
  expect(fs.readFileSync(file)).toEqual(audio);
  expect(runCli(['--force', recording('alias.wav'), recording('alias.mp3')], gateway()).status).toBe(1);
});

test('a quoted glob finds recordings in a path with spaces and deduplicates literal inputs', () => {
  const directory = path.join(tmpDir, 'team calls');
  fs.mkdirSync(directory);
  const a = recording('team calls/call 1.mp3');
  const b = recording('team calls/call 2.mp3');
  const run = runCli(['--dry-run', '--json', path.join(directory, '*.mp3'), b]);
  expect(run.status).toBe(0);
  expect(JSON.parse(run.stdout).results.map(row => row.input).sort()).toEqual([fs.realpathSync(a), fs.realpathSync(b)]);
});

test('dry run estimates only uploads without keys, writes or requests', () => {
  const file = path.join(tmpDir, 'estimate.wav');
  const out = path.join(tmpDir, 'preview');
  expect(spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'anullsrc', '-t', '36', file]).status).toBe(0);
  const result = runCli(['--dry-run', '--output-dir', out, file], {
    env: { TRANSCRIBE_LOG_DIR: out },
  });
  expect(result.status).toBe(0);
  expect(result.stdout).toContain('$0.0010');
  expect(result.stdout).toContain(path.join(out, 'estimate.txt'));
  expect(result.stdout).toContain(path.join(out, 'estimate.transcript.raw.json'));
  expect(fs.existsSync(out)).toBe(false);
});

test('renders all requested formats from one response and preserves existing edits', () => {
  const base = path.join(tmpDir, 'export');
  fs.writeFileSync(base + '.transcript.raw.json', JSON.stringify(sample));
  fs.writeFileSync(base + '.txt', 'Speaker 1: edited');
  const result = runCli(['--speakers', '--format', 'txt,md', '--format', 'srt,vtt', base + '.transcript.raw.json']);
  expect(result.status).toBe(0);
  expect(fs.readFileSync(base + '.txt', 'utf8')).toBe('Speaker 1: edited');
  expect(fs.readFileSync(base + '.md', 'utf8')).toContain('**Speaker 1:** Ready?');
  expect(fs.readFileSync(base + '.srt', 'utf8')).toBe('1\n00:00:00,250 --> 00:00:00,950\nSpeaker 1: Ready?\n\n');
  expect(fs.readFileSync(base + '.vtt', 'utf8')).toBe('WEBVTT\n\n00:00:00.250 --> 00:00:00.950\nSpeaker 1: Ready?\n\n');
});

test('offsets caption times for each part and fails on missing timing', () => {
  const base = path.join(tmpDir, 'timed');
  const raw = base + '.transcript.raw.json';
  fs.writeFileSync(raw, JSON.stringify({ chunks: [0, 60000].map(offsetMilliseconds => ({ offsetMilliseconds, response: sample })) }));
  expect(runCli(['--format', 'srt', raw]).status).toBe(0);
  expect(fs.readFileSync(base + '.srt', 'utf8')).toContain('2\n00:01:00,250 --> 00:01:00,950');
  fs.writeFileSync(raw, JSON.stringify({ text: 'No times' }));
  expect(runCli(['--format', 'vtt', raw]).status).toBe(1);
  expect(fs.existsSync(base + '.vtt')).toBe(false);
});

test('rejects invalid format before any upload', () => {
  expect(runCli(['--format', 'exe', recording('unsafe.mp3')], gateway()).status).toBe(2);
  expect(fs.existsSync(path.join(tmpDir, 'unsafe.txt'))).toBe(false);
});

test('json keeps stdout parseable for success, local reuse, previews and errors', () => {
  const input = recording('machine.mp3');
  const result = runCli(['--json', '--speakers', input], gateway());
  const output = JSON.parse(result.stdout);
  expect(result.status).toBe(0);
  expect(output.results[0].action).toBe('transcribe');
  expect(output.results[0].model).toBe('microsoft/mai-transcribe-2.5');
  expect(output.results[0].files).toHaveLength(2);
  expect(output.totalCost).toBeGreaterThan(0);
  const preview = JSON.parse(runCli(['--json', '--dry-run', input]).stdout);
  expect(preview.dryRun).toBe(true);
  expect(preview.results[0].action).toBe('skip');
  expect(preview.totalCost).toBe(0);
  const missing = runCli(['--json', '--format', 'bad', input]);
  expect(missing.status).toBe(2);
  expect(JSON.parse(missing.stderr).error).toContain('--format');
  const mixed = runCli(['--json', input, recording('broken.mp3')], gateway({ text: '' }));
  expect(mixed.status).toBe(1);
  const failed = JSON.parse(mixed.stdout);
  expect(failed.results.map(r => r.action)).toEqual(['skip', 'failed']);
  expect(failed.results[1].error).toContain('No speech');
  expect(failed.totalCost).toBeNull();
});

test('a new export directory reuses JSON beside the input without a key', () => {
  const input = recording('reuse-output.mp3');
  fs.writeFileSync(path.join(tmpDir, 'reuse-output.transcript.raw.json'), JSON.stringify(sample));
  const dir = path.join(tmpDir, 'offline-output');
  const args = ['--json', '--format', 'md', '--output-dir', dir, input];
  expect(JSON.parse(runCli(['--dry-run', ...args]).stdout).results[0].action).toBe('render');
  const result = runCli(args);
  expect(result.status).toBe(0);
  expect(JSON.parse(result.stdout).totalCost).toBe(0);
  expect(fs.readFileSync(path.join(dir, 'reuse-output.md'), 'utf8')).toContain('Ready?');
});

test('keeps a usable paid response if a requested caption cannot be produced', () => {
  const input = recording('partial.mp3');
  const response = { text: 'Hello', durationInSeconds: 4 };
  const result = runCli(['--json', '--format', 'srt', input], gateway(response));
  expect(result.status).toBe(1);
  const [failed] = JSON.parse(result.stdout).results;
  expect(failed.action).toBe('failed');
  expect(failed.files).toHaveLength(1);
  expect(JSON.parse(fs.readFileSync(failed.files[0], 'utf8'))).toEqual(response);
  expect(runCli([input]).status).toBe(0);
  expect(fs.readFileSync(path.join(tmpDir, 'partial.txt'), 'utf8')).toBe('Hello');
});

test('help explains paid and offline operations without starting a batch', () => {
  const result = runCli(['--help']);
  expect(result.status).toBe(0);
  expect(result.stdout).toContain('call.transcript.raw.json');
  for (const flag of ['--json', '--dry-run', '--force', '--output-dir', '--format']) {
    expect(result.stdout).toContain(flag);
  }
});

test('a replaced source cannot silently reuse text or JSON even when the size matches', () => {
  const input = recording('changed.mp3');
  expect(runCli([input], gateway()).status).toBe(0);
  const changed = Buffer.from(audio);
  changed[changed.length - 1] ^= 1;
  fs.writeFileSync(input, changed);
  for (const args of [[input], ['--format', 'md', input], ['--output-dir', path.join(tmpDir, 'new'), input]]) {
    const result = runCli(args);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Recording changed');
  }
  expect(runCli(['--force', input], gateway()).status).toBe(0);
  expect(runCli([input]).status).toBe(0);
});

test('resumes a failed split without resending or rebilling the completed part', () => {
  const dir = fs.mkdtempSync(path.join(tmpDir, 'resume-'));
  const input = path.join(dir, 'input.wav');
  expect(spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'anullsrc', '-t', '4', input]).status).toBe(0);
  const preload = path.join(dir, 'fail-last.js');
  fs.writeFileSync(preload, `
    let n = 0;
    globalThis.fetch = async () => {
      if (++n === 1) return new Response('', {status:413});
      if (n === 3) return new Response('', {status:400});
      return Response.json(${JSON.stringify(sample)});
    };
  `);
  const args = ['--json', input];
  const failed = runCli(args, { preload, env: { AI_GATEWAY_API_KEY: 'test' } });
  expect(failed.status).toBe(1);
  expect(fs.readdirSync(dir).some(f => f.endsWith('.partial.json'))).toBe(true);
  const preview = JSON.parse(runCli(['--dry-run', ...args]).stdout);
  expect(preview.results[0]).toMatchObject({ resumedParts: 1, uploadSeconds: 2, duration: 4 });
  expect(preview.totalCost).toBeCloseTo(2 * 0.10 / 3600, 9);
  const resumed = runCli(args, gateway({ ...sample, text: 'Last' }));
  expect(resumed.status).toBe(0);
  expect(fs.readFileSync(path.join(dir, 'input.txt'), 'utf8')).toBe('Ready?\n\nLast');
  expect(JSON.parse(resumed.stdout).totalCost).toBeCloseTo(2 * 0.10 / 3600, 8);
  expect(fs.readdirSync(dir).some(f => f.endsWith('.partial.json'))).toBe(false);
});

test('the default log directory belongs to the user and doctor checks the same location', () => {
  const home = fs.mkdtempSync(path.join(tmpDir, 'home-'));
  const env = {
    HOME: home, USERPROFILE: home, LOCALAPPDATA: home, XDG_STATE_HOME: home,
    TRANSCRIBE_LOG_DIR: '', AI_GATEWAY_API_KEY: 'mock',
  };
  const dir = process.platform === 'darwin' ? path.join(home, 'Library', 'Logs', 'transcribe')
    : path.join(home, 'transcribe', 'logs');
  const raw = path.join(tmpDir, 'user-log.transcript.raw.json');
  fs.writeFileSync(raw, JSON.stringify(sample));
  const run = runCli(['--json', raw], { env });
  expect(run.status).toBe(0);
  const { logFile } = JSON.parse(run.stdout);
  expect(path.dirname(logFile)).toBe(dir);
  expect(JSON.parse(fs.readFileSync(logFile, 'utf8')).action).toBe('render');
  fs.rmSync(dir, { recursive: true });
  fs.writeFileSync(dir, 'blocked');
  const check = JSON.parse(runCli(['doctor', '--json'], { env }).stdout);
  expect(check.checks.find(item => item.name === 'logs').status).toBe('warn');
});

test('diagnostic log failures preserve successful uploads and files', () => {
  const logDir = recording('blocked.log');
  const mock = gateway();
  mock.env.TRANSCRIBE_LOG_DIR = logDir;
  const run = runCli(['--json', recording('logged.mp3')], mock);
  expect(run.status).toBe(0);
  const report = JSON.parse(run.stdout);
  expect(report.logFile).toBeNull();
  expect(report.results[0].warnings.join(' ')).toContain('TRANSCRIBE_LOG_DIR');
  expect(fs.readFileSync(report.results[0].files[0], 'utf8')).toBe('Ready?');
});

test('reuse checks speaker labels and caption timing without overwriting edits', () => {
  const input = recording('edited.mp3');
  const text = path.join(tmpDir, 'edited.txt');
  fs.writeFileSync(text, 'Personal edits');
  for (const extra of [[], ['--dry-run']]) {
    const result = runCli([...extra, '--speakers', input]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('speaker labels');
  }
  expect(fs.readFileSync(text, 'utf8')).toBe('Personal edits');
  fs.writeFileSync(text, 'Speaker 1.2: Personal edits');
  expect(runCli(['--speakers', input]).status).toBe(0);
  fs.writeFileSync(path.join(tmpDir, 'edited.srt'), 'no cues');
  expect(runCli(['--format', 'srt', input]).stderr).toContain('timed cues');
});

test('preflight rejects impossible local captions before any paid work', () => {
  const raw = path.join(tmpDir, 'untimed-preview.transcript.raw.json');
  fs.writeFileSync(raw, JSON.stringify({ text: 'No cues' }));
  const file = recording('preflight.mp3');
  for (const mode of [['--dry-run'], []]) {
    const result = runCli([...mode, '--format', 'srt', file, raw], gateway());
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('timed speech');
    expect(fs.existsSync(path.join(tmpDir, 'preflight.srt'))).toBe(false);
  }
});

test('machine problems distinguish unsafe retries from a rejected request', () => {
  for (const status of [503, 429]) {
    const preload = path.join(tmpDir, 'request-problem.js');
    fs.writeFileSync(preload, `globalThis.fetch = async () => Response.json(
      { error: { message: "private remote text" } },
      { status: ${status}, headers: { 'x-vercel-id': 'req_123', 'retry-after': '9' } });`);
    const r = runCli(['--json', recording('problem.mp3')], { preload, env: { AI_GATEWAY_API_KEY: 'test' } });
    expect(r.status).toBe(1);
    const report = JSON.parse(r.stdout || r.stderr);
    const problem = report.results[0].problem;
    expect(problem).toMatchObject({ requestId: 'req_123', retryable: status === 429,
      reason: status === 429 ? 'rate_limited' : 'unknown_outcome' });
    if (status === 429) expect(problem.retryAfter).toBe(9);
    expect(r.stdout + r.stderr).not.toContain('private remote text');
  }
});

test('missing speaker labels suggest a no-charge preview with literal arguments', () => {
  const input = recording('a $call.mp3');
  fs.writeFileSync(path.join(tmpDir, 'a $call.txt'), 'hello');
  const run = runCli(['--json', '--speakers', input]);
  const error = JSON.parse(run.stdout || run.stderr);
  expect(error.reason).toBe('missing_speaker_labels');
  expect(error.next[0].argv).toEqual(['transcribe', '--dry-run', '--force', '--speakers', '--', fs.realpathSync(input)]);
});

test('v2 separates complete failures, paths and receipts while retaining v1 opt-in', () => {
  const incorrect = ['--json', '--spekaers'];
  const usage = runCli(incorrect);
  expect(usage.status).toBe(2);
  expect(usage.stdout).toBe('');
  expect(JSON.parse(usage.stderr)).toMatchObject({ reason: 'unknown_option', status: 'action_required' });
  const legacy = runCli(incorrect, { env: { TRANSCRIBE_COMPAT: '1' } });
  expect(legacy.status).toBe(1);
  expect(legacy.stderr).toBe('');
  expect(JSON.parse(legacy.stdout).ok).toBe(false);
  const input = recording('pipes.mp3');
  const bad = runCli(['--json', input], gateway({ text: '' }));
  expect(bad.stdout).toBe('');
  expect(JSON.parse(bad.stderr).reason).toBe('no_speech');
  const ok = runCli([input], gateway());
  expect(ok.stdout.trim().split('\n')).toEqual(['pipes.txt', 'pipes.transcript.raw.json']
    .map(name => path.join(fs.realpathSync(tmpDir), name)));
  expect(ok.stderr).toContain('Log:');
  const old = runCli([input], { env: { TRANSCRIBE_COMPAT: '1' } });
  expect(old.stdout).toContain('Minutes');
});

test('progress names phases on stderr and stays silent in JSON mode', () => {
  const input = recording('phases.mp3');
  const human = runCli([input], gateway());
  for (const phase of ['Preparing', 'Uploading part 1/1', 'Transcribing', 'Saving']) {
    expect(human.stderr).toContain(phase);
    expect(human.stdout).not.toContain(phase);
  }
  const machine = runCli(['--json', '--force', input], gateway());
  expect(machine.status).toBe(0);
  expect(machine.stderr).toBe('');
});

test.each([['SIGINT', 130], ['SIGTERM', 143], ['SIGHUP', 129]])(
  'handles %s during a request without starting another recording', (signal, code) => {
    const input = recording(signal + '.mp3');
    const count = input + '.count';
    const preload = input + '.mjs';
    fs.writeFileSync(preload, `
      import fs from 'node:fs';
      globalThis.fetch = async (_, {signal}) => {
        fs.appendFileSync(${JSON.stringify(count)}, 'x');
        process.kill(process.pid, '${signal}');
        return new Promise((_, reject) => {
          const guard = setTimeout(() => reject(new Error('not aborted')), 1500);
          signal.addEventListener('abort', () => { clearTimeout(guard); reject(signal.reason); });
        });
      };
    `);
    const run = spawnSync('node', ['--import', preload, CLI_PATH, '--json', input, recording(signal + '-next.mp3')], {
      encoding: 'utf8', timeout: 5000,
      env: { ...process.env, TRANSCRIBE_COMPAT: '', TRANSCRIBE_LOG_DIR: tmpDir, AI_GATEWAY_API_KEY: 'mock' },
    });
    expect(run.status).toBe(code);
    expect(run.stdout).toBe('');
    expect(JSON.parse(run.stderr)).toMatchObject({ reason: 'canceled', data: { remote: 'unknown' } });
    expect(fs.readFileSync(count, 'utf8')).toBe('x');
  }
);

test('Ctrl+C preserves completed chunks and earlier results in a partial batch', () => {
  const input = path.join(tmpDir, 'cancel.wav');
  expect(spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'anullsrc', '-t', '4', input]).status).toBe(0);
  const preload = input + '.mjs';
  fs.writeFileSync(preload, `
    let n = 0;
    globalThis.fetch = async (_, {signal}) => {
      if (++n === 1) return new Response('', { status: 413 });
      if (n === 2) return Response.json(${JSON.stringify(sample)});
      process.kill(process.pid, 'SIGINT');
      return new Promise((_, reject) => {
        const guard = setTimeout(() => reject(new Error('not aborted')), 1500);
        signal.addEventListener('abort', () => { clearTimeout(guard); reject(signal.reason); });
      });
    };`);
  const existing = recording('done.mp3');
  fs.writeFileSync(path.join(tmpDir, 'done.txt'), 'Already saved.');
  const run = spawnSync('node', ['--import', preload, CLI_PATH, '--json', existing, input], {
    encoding: 'utf8', timeout: 5000,
    env: { ...process.env, TRANSCRIBE_LOG_DIR: tmpDir, AI_GATEWAY_API_KEY: 'mock' },
  });
  expect(run.status).toBe(130);
  expect(run.stderr).toBe('');
  const partial = JSON.parse(run.stdout);
  expect(partial.status).toBe('partial');
  expect(partial.results[0].action).toBe('skip');
  expect(partial.results[1].problem.data).toMatchObject({ completedParts: 1, remote: 'unknown' });
  expect(JSON.parse(runCli(['--json', '--dry-run', input]).stdout).results[0].uploadSeconds).toBe(2);
});

test('machine help exposes accepted options and report shapes without configuration', () => {
  const result = runCli(['--help', '--json', '--bad'], { env: { TRANSCRIBE_PROVIDER: 'obsolete' } });
  expect(result.status).toBe(0);
  expect(result.stderr).toBe('');
  const help = JSON.parse(result.stdout);
  expect(help.options.find(o => o.name === '--format')).toMatchObject({
    type: 'string', values: ['txt', 'md', 'srt', 'vtt'], multiple: true, default: ['txt'],
  });
  expect(help.options.find(o => o.name === '--raw-json').default).toBe(true);
  expect(help.resultSchema.results.items.action).toContain('skip');
  expect(help.errorSchema.reason).toBe('string');
  expect(help.exitCodes['130']).toContain('canceled');
  for (const option of help.options) expect(help.usage).toContain(option.name);
  expect(runCli(['--dry-run', '--', '--help']).status).toBe(1);
});

test('caption reuse accepts mixed known and unknown speakers and rejects reversed cues', () => {
  const raw = path.join(tmpDir, 'mixed-cues.transcript.raw.json');
  const azure = sample.providerMetadata.azure;
  const phrase = azure.phrases[0];
  fs.writeFileSync(raw, JSON.stringify({ ...sample, providerMetadata: { azure: {
    phrases: [phrase, { ...phrase, speaker: null, offsetMilliseconds: 1200 }],
  } } }));
  const args = ['--json', '--format=srt,vtt', '--speakers', raw];
  expect(runCli(args).status).toBe(0);
  expect(JSON.parse(runCli(args).stdout).results[0].action).toBe('skip');
  const srt = path.join(tmpDir, 'mixed-cues.srt');
  fs.appendFileSync(srt, '3\n00:00:02,000 -> 00:00:03,000\nUnlabeled cue\n');
  expect(JSON.parse(runCli(args).stderr).reason).toBe('invalid_captions');
  fs.writeFileSync(srt, '1\n00:00:03,000 --> 00:00:01,000\nSpeaker 1: Backwards\n');
  expect(JSON.parse(runCli(args).stderr).reason).toBe('invalid_captions');
});

test('invalid media anywhere in the batch stops both preview and paid work', () => {
  const input = recording('precheck.mp3');
  const invalid = path.join(tmpDir, 'broken-media.mp3');
  fs.writeFileSync(invalid, 'no audio');
  for (const flags of [[], ['--dry-run']]) {
    const result = runCli(['--json', ...flags, input, invalid], gateway());
    expect(result.status).toBe(1);
    expect(JSON.parse(result.stderr).reason).toBe('invalid_media');
    expect(fs.existsSync(path.join(tmpDir, 'precheck.txt'))).toBe(false);
  }
});

test.skipIf(process.getuid?.() === 0 || process.platform === 'win32')('a read-only destination blocks the batch unless its job is skipped', () => {
  const first = recording('before-blocked.mp3');
  const dir = path.join(tmpDir, 'read-only');
  fs.mkdirSync(dir);
  const last = recording('read-only/last.mp3');
  const saved = recording('read-only/saved.mp3');
  fs.writeFileSync(path.join(dir, 'saved.txt'), 'Saved');
  const preload = path.join(tmpDir, 'no-upload.js');
  fs.writeFileSync(preload, 'globalThis.fetch = () => process.exit(87);');
  fs.chmodSync(dir, 0o555);
  try {
    for (const flags of [['--dry-run'], []]) {
      for (const args of [[first, last], ['--output-dir', path.join(dir, 'nested', 'out'), first]]) {
        const run = runCli(['--json', ...flags, ...args], { preload, env: { AI_GATEWAY_API_KEY: 'mock' } });
        expect(run.status).toBe(1);
        expect(JSON.parse(run.stderr)).toMatchObject({
          reason: 'invalid_output_directory', status: 'action_required', results: [],
        });
      }
      const skip = runCli(['--json', ...flags, saved], { preload });
      expect(JSON.parse(skip.stdout).results[0].action).toBe('skip');
    }
    expect(fs.existsSync(path.join(tmpDir, 'before-blocked.txt'))).toBe(false);
    expect(fs.existsSync(path.join(dir, 'nested'))).toBe(false);
  } finally {
    fs.chmodSync(dir, 0o755);
  }
});

test('a local export on a volume without hard links blocks earlier uploads', () => {
  const first = recording('before-local.mp3');
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(tmpDir, 'no-links-')));
  const raw = path.join(dir, 'local.transcript.raw.json');
  fs.writeFileSync(raw, JSON.stringify(sample));
  const preload = path.join(tmpDir, 'no-links.js');
  fs.writeFileSync(preload, `
    import fs from 'node:fs';
    const link = fs.linkSync;
    fs.linkSync = (from, to) => {
      if (to.startsWith(${JSON.stringify(dir + path.sep)})) throw Object.assign(new Error(), { code: 'ENOTSUP' });
      link(from, to);
    };
    globalThis.fetch = () => process.exit(87);
  `);
  const run = runCli(['--json', first, raw], { preload, env: { AI_GATEWAY_API_KEY: 'mock' } });
  expect(run.status).toBe(1);
  expect(JSON.parse(run.stderr)).toMatchObject({ reason: 'invalid_output_directory', results: [] });
  expect(fs.readdirSync(dir)).toEqual([path.basename(raw)]);
  expect(runCli(['--force', raw], { preload }).status).toBe(0);
  expect(fs.readFileSync(path.join(dir, 'local.txt'), 'utf8')).toBe('Ready?');
});

test('a saved part without speaker data blocks the next paid part', () => {
  const input = path.join(tmpDir, 'resume-labels.wav');
  expect(spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'anullsrc', '-t', '4', input]).status).toBe(0);
  const preload = input + '.js';
  fs.writeFileSync(preload, `
    let n = 0;
    globalThis.fetch = async () => {
      if (++n === 1) return new Response('', { status: 413 });
      if (n === 2) return Response.json({ text: 'No labels' });
      return new Response('', { status: 400 });
    };`);
  const args = ['--speakers', '--json', input];
  expect(runCli(args, { preload, env: { AI_GATEWAY_API_KEY: 'mock' } }).status).toBe(1);
  for (const mode of [['--dry-run'], []]) {
    const retry = runCli([...mode, ...args]);
    expect(retry.status).toBe(1);
    expect(JSON.parse(retry.stderr).reason).toBe('missing_speaker_labels');
  }
});

test('human previews distinguish unmeasured skips and list paths without duplicate receipts', () => {
  const input = recording('clean-preview.mp3');
  fs.writeFileSync(path.join(tmpDir, 'clean-preview.txt'), 'Saved.');
  const run = runCli(['--dry-run', input]);
  expect(run.status).toBe(0);
  expect(run.stdout).toContain('Skip');
  expect(run.stdout).toContain('No files written');
  expect(run.stdout).not.toContain('0.00 minutes');
  expect(run.stdout.match(/clean-preview\.mp3/g)).toHaveLength(1);
  expect(run.stdout).toContain('clean-preview.txt');
  const plan = JSON.parse(runCli(['--dry-run', '--json', '--force', input]).stdout);
  expect(plan.results[0].changes.map(change => change.action)).toEqual(['replace', 'create']);
});

describe('doctor', () => {
  test('checks the local setup without network, log writes or secrets', () => {
    const preload = path.join(tmpDir, 'offline.js');
    fs.writeFileSync(preload, 'globalThis.fetch = () => process.exit(87);');
    const env = { AI_GATEWAY_API_KEY: 'secret-value', TRANSCRIBE_LOG_DIR: path.join(tmpDir, 'unused') };
    const result = runCli(['--json', 'doctor'], { env, preload });
    expect(result.status).toBe(0);
    expect(result.stderr).toBe('');
    expect(result.stdout).not.toContain(env.AI_GATEWAY_API_KEY);
    expect(fs.existsSync(env.TRANSCRIBE_LOG_DIR)).toBe(false);
    const report = JSON.parse(result.stdout);
    expect(report).toMatchObject({ ok: true, status: 'ok', keySource: 'environment' });
    expect(report.checks.map(c => c.name)).toEqual(['node', 'ffmpeg', 'ffprobe', 'provider', 'credentials', 'logs']);
    expect(report.checks.every(c => c.status === 'pass')).toBe(true);
    const human = runCli(['doctor'], { env: { ...env, TRANSCRIBE_LOG_DIR: preload } });
    expect(human.status).toBe(0);
    expect(human.stdout).toContain('WARN  logs');
    expect(human.stdout).not.toContain(env.AI_GATEWAY_API_KEY);
  });

  test('returns all failures in one report even with a broken provider', () => {
    const preload = path.join(tmpDir, 'bad-path.js');
    fs.writeFileSync(preload, 'process.env.PATH = "/nonexistent";');
    const result = runCli(['doctor', '--json'], { env: { TRANSCRIBE_PROVIDER: 'obsolete' }, preload });
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    const report = JSON.parse(result.stderr);
    expect(report.ok).toBe(false);
    expect(report.checks.filter(c => c.status === 'fail').map(c => c.name))
      .toEqual(['node', 'ffmpeg', 'ffprobe', 'provider', 'credentials']);
    expect(result.stderr).toContain('AI_GATEWAY_API_KEY');
  });

  test('documents the command, rejects extra inputs and respects literal filenames', () => {
    const result = runCli(['doctor', '--help', '--json']);
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout).path).toBe('transcribe doctor');
    expect(runCli(['--help']).stdout).toContain('transcribe doctor');
    expect(runCli(['doctor', 'recording.mp3']).status).toBe(2);
    expect(runCli(['doctor', '--speakers']).status).toBe(2);
    expect(JSON.parse(runCli(['--json', '--', 'doctor']).stderr).reason).toBe('no_matching_files');
    expect(JSON.parse(runCli(['--json', '--keyterm', 'doctor', 'missing.mp3']).stderr).reason).toBe('no_matching_files');
  });
});

describe('auth status', () => {
  const env = { AI_GATEWAY_API_KEY: 'test-private-key' };
  function mockAuth(code) {
    const preload = path.join(tmpDir, 'auth-mock.js');
    fs.writeFileSync(preload, `
      globalThis.fetch = async (url, request) => {
        if (url !== 'https://ai-gateway.vercel.sh/v1/credits' || request.method !== 'GET' ||
            request.headers.Authorization !== 'Bearer test-private-key' || request.body !== undefined ||
            request.redirect !== 'error' || !request.signal) process.exit(87);
        ${code}
      };
    `);
    return preload;
  }

  test('uses a read-only request, keeps zero balances valid and prints no account data', () => {
    const preload = mockAuth('return Response.json({ balance: "0", total_used: "1729.99" });');
    const result = runCli(['auth', 'status', '--json'], { env, preload });
    expect(result.status).toBe(0);
    expect(result.stderr).toBe('');
    expect(JSON.parse(result.stdout)).toEqual({ ok: true, status: 'ok', authenticated: true, keySource: 'environment' });
    const human = runCli(['auth', 'status'], { env, preload });
    expect(human.stdout).toContain('Authenticated with Vercel AI Gateway');
    expect(human.stdout).not.toContain(env.AI_GATEWAY_API_KEY);
    expect(human.stdout).not.toContain('1729.99');
    expect(human.stderr).toBe('');
  });

  test('missing keys, help and bad syntax never contact Gateway', () => {
    const preload = mockAuth('process.exit(88);');
    const result = runCli(['--json', 'auth', 'status'], { preload });
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(JSON.parse(result.stderr).reason).toBe('missing_credentials');
    const help = runCli(['auth', '--help', '--json'], { env, preload });
    expect(JSON.parse(help.stdout).path).toBe('transcribe auth');
    for (const args of [[], ['unknown'], ['status', 'file.mp3'], ['status', '--force'], ['--', 'status']]) {
      const bad = runCli(['auth', ...args, '--json'], { env, preload });
      expect(bad.status).toBe(2);
    }
    expect(JSON.parse(runCli(['--json', '--', 'auth']).stderr).reason).toBe('no_matching_files');
  });

  test.each([
    [401, 'authentication_failed', false],
    [403, 'authentication_failed', false],
    [429, 'rate_limited', true],
    [503, 'gateway_rejected', true],
  ])('reports HTTP %i without leaking headers or response bodies', (status, reason, retryable) => {
    const preload = mockAuth(`return new Response(request.headers.Authorization, {
      status: ${status}, headers: { 'x-vercel-id': request.headers.Authorization }
    });`);
    const result = runCli(['auth', 'status', '--json'], { env, preload });
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).not.toContain(env.AI_GATEWAY_API_KEY);
    expect(JSON.parse(result.stderr)).toMatchObject({ ok: false, reason, retryable, data: { httpStatus: status } });
  });

  test.each([
    ['throw new Error(request.headers.Authorization)', 'network_error'],
    ['return new Response("not JSON")', 'invalid_response'],
    ['return Response.json({ balance: null })', 'invalid_response'],
    ['return Response.json({ error: request.headers.Authorization })', 'invalid_response'],
  ])('rejects unverifiable responses (%s)', (code, reason) => {
    const preload = mockAuth(code);
    const result = runCli(['--json', 'auth', 'status'], { env: { ...env, TRANSCRIBE_COMPAT: '1' }, preload });
    expect(result.status).toBe(1);
    expect(result.stderr).toBe('');
    expect(result.stdout).not.toContain(env.AI_GATEWAY_API_KEY);
    expect(JSON.parse(result.stdout)).toMatchObject({ ok: false, reason });
  });
});
