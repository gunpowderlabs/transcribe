import { describe, test, expect } from 'bun:test';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  DEFAULT_PROVIDER,
  parseArgs,
  deriveOutputPath,
  loadCliEnv,
  normalizeProvider,
} from '../lib.js';

const DEFAULT_PARSED_ARGS = {
  speakers: false,
  rawJson: true,
  version: false,
  provider: DEFAULT_PROVIDER,
  filePatterns: [],
};

describe('parseArgs', () => {
  test('returns defaults for empty args', () => {
    expect(parseArgs([])).toEqual(DEFAULT_PARSED_ARGS);
  });

  test('treats a single positional argument as a file pattern', () => {
    expect(parseArgs(['recording.mp3'])).toEqual({
      ...DEFAULT_PARSED_ARGS,
      filePatterns: ['recording.mp3'],
    });
  });

  test('collects multiple positional arguments in order', () => {
    expect(parseArgs(['a.mp3', 'b.wav', 'c.m4a'])).toEqual({
      ...DEFAULT_PARSED_ARGS,
      filePatterns: ['a.mp3', 'b.wav', 'c.m4a'],
    });
  });

  test('--speakers sets the speakers flag without consuming a positional', () => {
    expect(parseArgs(['--speakers', 'meeting.mp3'])).toEqual({
      ...DEFAULT_PARSED_ARGS,
      speakers: true,
      filePatterns: ['meeting.mp3'],
    });
  });

  test('--speakers can appear in any position', () => {
    expect(parseArgs(['a.mp3', '--speakers', 'b.mp3'])).toEqual({
      ...DEFAULT_PARSED_ARGS,
      speakers: true,
      filePatterns: ['a.mp3', 'b.mp3'],
    });
  });

  test('--speakers with no patterns leaves filePatterns empty', () => {
    expect(parseArgs(['--speakers'])).toEqual({
      ...DEFAULT_PARSED_ARGS,
      speakers: true,
    });
  });

  test('--version sets the version flag without consuming a positional', () => {
    expect(parseArgs(['--version'])).toEqual({
      ...DEFAULT_PARSED_ARGS,
      version: true,
    });
  });

  test('preserves glob-like patterns verbatim', () => {
    expect(parseArgs(['recordings/*.mp3', 'folder/**/*.wav'])).toEqual({
      ...DEFAULT_PARSED_ARGS,
      filePatterns: ['recordings/*.mp3', 'folder/**/*.wav'],
    });
  });

  test('--provider sets the transcription provider', () => {
    expect(parseArgs(['--provider', 'gateway', 'meeting.mp3'])).toEqual({
      ...DEFAULT_PARSED_ARGS,
      filePatterns: ['meeting.mp3'],
    });
  });

  test('--provider=value sets the transcription provider', () => {
    expect(parseArgs(['--provider=GATEWAY', 'meeting.mp3'])).toEqual({
      ...DEFAULT_PARSED_ARGS,
      filePatterns: ['meeting.mp3'],
    });
  });

  test('--provider requires a value', () => {
    expect(() => parseArgs(['--provider'])).toThrow('--provider requires a value');
  });

  test('the last JSON flag wins without consuming a file pattern', () => {
    expect(parseArgs(['--raw-json', 'a.mp3', '--no-raw-json', 'b.mp3'])).toEqual({
      ...DEFAULT_PARSED_ARGS,
      rawJson: false,
      filePatterns: ['a.mp3', 'b.mp3'],
    });
    expect(parseArgs(['--no-raw-json', '--raw-json'])).toEqual(DEFAULT_PARSED_ARGS);
  });

  test('accepts multiple Gateway vocabulary hints and a quoted file pattern', () => {
    const options = parseArgs([
      '--provider', 'gateway', '--raw-json', '--keyterm', 'AI Gateway',
      '--keyterm', 'MAI-Transcribe', 'recordings/*.mp3',
    ]);

    expect(options).toMatchObject({
      provider: 'gateway',
      rawJson: true,
      keyterms: ['AI Gateway', 'MAI-Transcribe'],
      filePatterns: ['recordings/*.mp3'],
    });
  });

  test('rejects unsupported providers', () => {
    expect(() => parseArgs(['--provider', 'other'])).toThrow('Unsupported provider');
  });

  test('rejects unknown options and suggests a close spelling', () => {
    expect(() => parseArgs(['--spekaers', 'a.mp3'])).toThrow('Did you mean --speakers');
    expect(() => parseArgs(['--unknown'])).toThrow('Unknown option');
    expect(() => parseArgs(['--constructor'])).toThrow('Unknown option');
  });

  test('supports inline values, aliases and literal filenames', () => {
    expect(parseArgs(['--format=md,srt', '--keyterm=one=two', '--speakers=false', '--', '--help']))
      .toMatchObject({ formats: ['md', 'srt'], keyterms: ['one=two'], speakers: false, filePatterns: ['--help'] });
    expect(parseArgs(['-v']).version).toBe(true);
    expect(() => parseArgs(['--raw-json=maybe'])).toThrow();
    expect(() => parseArgs(['--output-dir', '--force'])).toThrow();
  });
});

describe('normalizeProvider', () => {
  test.each(['deepgram', 'dg', 'assembly', 'assemblyai', 'aai'])('rejects disabled provider %s', (provider) => {
    expect(() => normalizeProvider(provider)).toThrow(`Unsupported provider "${provider}"`);
  });

  test('defaults to the default provider when omitted', () => {
    expect(normalizeProvider()).toBe(DEFAULT_PROVIDER);
  });
});

describe('deriveOutputPath', () => {
  test('replaces .mp3 with .txt', () => {
    expect(deriveOutputPath('audio.mp3')).toBe('audio.txt');
  });

  test('replaces .wav with .txt', () => {
    expect(deriveOutputPath('clip.wav')).toBe('clip.txt');
  });

  test('replaces .m4a with .txt', () => {
    expect(deriveOutputPath('voice.m4a')).toBe('voice.txt');
  });

  test('preserves directory paths', () => {
    expect(deriveOutputPath('/abs/path/to/file.mp3')).toBe('/abs/path/to/file.txt');
  });

  test('handles relative paths with ./', () => {
    expect(deriveOutputPath('./recordings/a.mp3')).toBe('./recordings/a.txt');
  });

  test('only replaces the final extension when filename has multiple dots', () => {
    expect(deriveOutputPath('episode.1.intro.mp3')).toBe('episode.1.intro.txt');
  });

  test('appends .txt for filenames without an extension', () => {
    expect(deriveOutputPath('noext')).toBe('noext.txt');
  });

  test('does not strip extensions buried inside directory names', () => {
    expect(deriveOutputPath('./backup.old/file.mp3')).toBe('./backup.old/file.txt');
  });
});

describe('loadCliEnv', () => {
  test('loads .env from the CLI directory instead of the invocation cwd', () => {
    const envKey = 'TRANSCRIBE_TEST_LOCAL_ENV';
    const originalCwd = process.cwd();
    const originalEnvValue = process.env[envKey];
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'transcribe-env-test-'));
    const cliDir = path.join(tmpDir, 'cli');
    const invocationDir = path.join(tmpDir, 'invocation');

    fs.mkdirSync(cliDir);
    fs.mkdirSync(invocationDir);
    fs.writeFileSync(path.join(cliDir, '.env'), `${envKey}=from-cli\n`);
    fs.writeFileSync(path.join(invocationDir, '.env'), `${envKey}=from-cwd\n`);

    try {
      delete process.env[envKey];
      process.chdir(invocationDir);

      const result = loadCliEnv(cliDir, {
        homeEnvPath: path.join(tmpDir, 'missing-home-env.local'),
      });

      expect(result.parsed).toEqual({ [envKey]: 'from-cli' });
      expect(process.env[envKey]).toBe('from-cli');
    } finally {
      process.chdir(originalCwd);
      if (originalEnvValue === undefined) {
        delete process.env[envKey];
      } else {
        process.env[envKey] = originalEnvValue;
      }
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('loads ~/.env.local-style values without overriding the project .env', () => {
    const projectKey = 'TRANSCRIBE_TEST_PROJECT_PRECEDENCE';
    const homeOnlyKey = 'TRANSCRIBE_TEST_HOME_ONLY';
    const originalProjectEnvValue = process.env[projectKey];
    const originalHomeEnvValue = process.env[homeOnlyKey];
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'transcribe-home-env-test-'));
    const cliDir = path.join(tmpDir, 'cli');
    const homeEnvPath = path.join(tmpDir, '.env.local');

    fs.mkdirSync(cliDir);
    fs.writeFileSync(path.join(cliDir, '.env'), `${projectKey}=from-project\n`);
    fs.writeFileSync(
      homeEnvPath,
      `${projectKey}=from-home\n${homeOnlyKey}=from-home\n`
    );

    try {
      delete process.env[projectKey];
      delete process.env[homeOnlyKey];

      const result = loadCliEnv(cliDir, { homeEnvPath });

      expect(result.parsed).toEqual({
        [projectKey]: 'from-project',
        [homeOnlyKey]: 'from-home',
      });
      expect(process.env[projectKey]).toBe('from-project');
      expect(process.env[homeOnlyKey]).toBe('from-home');
    } finally {
      if (originalProjectEnvValue === undefined) {
        delete process.env[projectKey];
      } else {
        process.env[projectKey] = originalProjectEnvValue;
      }

      if (originalHomeEnvValue === undefined) {
        delete process.env[homeOnlyKey];
      } else {
        process.env[homeOnlyKey] = originalHomeEnvValue;
      }

      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
