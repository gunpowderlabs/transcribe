import { describe, test, expect } from 'bun:test';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  ASSEMBLYAI_API_KEY_ENV_VARS,
  ASSEMBLYAI_PRICING,
  PRICING,
  DEFAULT_ASSEMBLYAI_MODEL,
  DEFAULT_ASSEMBLYAI_SPEECH_MODELS,
  DEFAULT_MODEL,
  DEFAULT_DIARIZE_MODEL,
  DEFAULT_PROVIDER,
  buildAssemblyAIOptions,
  buildDeepgramOptions,
  parseArgs,
  deriveOutputPath,
  calculateAssemblyAICost,
  calculateCost,
  formatAssemblyAITranscript,
  formatTranscript,
  getAssemblyAIApiKey,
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

  test('unknown flags are passed through as patterns (current behavior)', () => {
    expect(parseArgs(['--unknown', 'a.mp3'])).toEqual({
      ...DEFAULT_PARSED_ARGS,
      filePatterns: ['--unknown', 'a.mp3'],
    });
  });
});

describe('normalizeProvider', () => {
  test.each(['deepgram', 'dg', 'assembly', 'assemblyai', 'aai'])('rejects disabled provider %s', (provider) => {
    expect(() => normalizeProvider(provider)).toThrow(`Provider "${provider}" is disabled`);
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

describe('calculateCost', () => {
  test('returns the unknown model and default pricing when modelInfo is missing', () => {
    const result = calculateCost(60, null);
    expect(result.model).toBe('unknown');
    expect(result.pricePerMinute).toBe(PRICING[DEFAULT_MODEL]);
    expect(result.durationInMinutes).toBe(1);
    expect(result.estimatedCost).toBeCloseTo(PRICING[DEFAULT_MODEL]);
  });

  test('returns the unknown model when modelInfo is undefined', () => {
    const result = calculateCost(120, undefined);
    expect(result.model).toBe('unknown');
    expect(result.pricePerMinute).toBe(PRICING[DEFAULT_MODEL]);
  });

  test('returns the unknown model when modelInfo is an empty object', () => {
    const result = calculateCost(60, {});
    expect(result.model).toBe('unknown');
    expect(result.pricePerMinute).toBe(PRICING[DEFAULT_MODEL]);
  });

  test('extracts nova-3 from "general-nova-3" arch', () => {
    const modelInfo = {
      'abc-123': { arch: 'general-nova-3', name: 'general' },
    };
    const result = calculateCost(60, modelInfo);
    expect(result.model).toBe('nova-3');
    expect(result.pricePerMinute).toBe(PRICING['nova-3']);
  });

  test('extracts nova-2 from "general-nova-2" arch', () => {
    const modelInfo = {
      'abc-123': { arch: 'general-nova-2' },
    };
    const result = calculateCost(60, modelInfo);
    expect(result.model).toBe('nova-2');
    expect(result.pricePerMinute).toBe(PRICING['nova-2']);
  });

  test('falls back to name when arch is missing', () => {
    const modelInfo = {
      'abc-123': { name: 'enhanced' },
    };
    const result = calculateCost(60, modelInfo);
    expect(result.model).toBe('enhanced');
    expect(result.pricePerMinute).toBe(PRICING['enhanced']);
  });

  test('prefers arch over name when both are present', () => {
    const modelInfo = {
      'abc-123': { arch: 'general-nova-3', name: 'enhanced' },
    };
    const result = calculateCost(60, modelInfo);
    expect(result.model).toBe('nova-3');
    expect(result.pricePerMinute).toBe(PRICING['nova-3']);
  });

  test('uses default pricing for an unrecognized model name', () => {
    const modelInfo = {
      'abc-123': { name: 'mystery-model' },
    };
    const result = calculateCost(60, modelInfo);
    expect(result.model).toBe('mystery-model');
    expect(result.pricePerMinute).toBe(PRICING[DEFAULT_MODEL]);
  });

  test('matches whisper directly', () => {
    const modelInfo = {
      'abc-123': { name: 'whisper' },
    };
    const result = calculateCost(60, modelInfo);
    expect(result.model).toBe('whisper');
    expect(result.pricePerMinute).toBe(PRICING['whisper']);
  });

  test('reads from the first key when modelInfo has multiple', () => {
    const modelInfo = {
      first: { arch: 'general-nova-3' },
      second: { arch: 'general-nova-2' },
    };
    const result = calculateCost(60, modelInfo);
    expect(result.model).toBe('nova-3');
  });

  test('computes duration in minutes correctly', () => {
    const modelInfo = { x: { arch: 'general-nova-3' } };
    expect(calculateCost(0, modelInfo).durationInMinutes).toBe(0);
    expect(calculateCost(30, modelInfo).durationInMinutes).toBe(0.5);
    expect(calculateCost(60, modelInfo).durationInMinutes).toBe(1);
    expect(calculateCost(150, modelInfo).durationInMinutes).toBe(2.5);
  });

  test('estimatedCost is duration in minutes times price per minute', () => {
    const modelInfo = { x: { arch: 'general-nova-2' } };
    const result = calculateCost(120, modelInfo);
    expect(result.estimatedCost).toBeCloseTo(2 * PRICING['nova-2']);
  });

  test('estimatedCost is zero for zero duration', () => {
    const result = calculateCost(0, { x: { arch: 'general-nova-3' } });
    expect(result.estimatedCost).toBe(0);
  });

  test('handles missing inner model object gracefully', () => {
    const result = calculateCost(60, { 'abc-123': null });
    expect(result.model).toBe('unknown');
    expect(result.pricePerMinute).toBe(PRICING[DEFAULT_MODEL]);
  });
});

describe('calculateAssemblyAICost', () => {
  test('uses Universal-3.5 Pro pricing by default', () => {
    const result = calculateAssemblyAICost(60, null);

    expect(result.model).toBe(DEFAULT_ASSEMBLYAI_MODEL);
    expect(result.pricePerMinute).toBe(ASSEMBLYAI_PRICING[DEFAULT_ASSEMBLYAI_MODEL]);
    expect(result.durationInMinutes).toBe(1);
    expect(result.estimatedCost).toBeCloseTo(ASSEMBLYAI_PRICING[DEFAULT_ASSEMBLYAI_MODEL]);
  });

  test('uses Universal-2 pricing when that model was used', () => {
    const result = calculateAssemblyAICost(120, 'universal-2');

    expect(result.model).toBe('universal-2');
    expect(result.pricePerMinute).toBe(ASSEMBLYAI_PRICING['universal-2']);
    expect(result.estimatedCost).toBeCloseTo(2 * ASSEMBLYAI_PRICING['universal-2']);
  });

  test('adds speaker diarization pricing when speakers are requested', () => {
    const result = calculateAssemblyAICost(60, 'universal-3-5-pro', { speakers: true });

    expect(result.pricePerMinute).toBeCloseTo(
      ASSEMBLYAI_PRICING['universal-3-5-pro'] + ASSEMBLYAI_PRICING.speakerDiarization
    );
    expect(result.estimatedCost).toBeCloseTo(result.pricePerMinute);
  });
});

describe('buildDeepgramOptions', () => {
  test('uses the default transcription options without diarization', () => {
    expect(buildDeepgramOptions()).toEqual({
      model: DEFAULT_MODEL,
      smart_format: true,
      punctuate: true,
    });
  });

  test('uses the latest Deepgram diarizer when speakers are requested', () => {
    expect(buildDeepgramOptions({ speakers: true })).toEqual({
      model: DEFAULT_MODEL,
      smart_format: true,
      punctuate: true,
      diarize_model: DEFAULT_DIARIZE_MODEL,
    });
  });

  test('does not send the deprecated boolean diarize parameter', () => {
    expect(buildDeepgramOptions({ speakers: true })).not.toHaveProperty('diarize');
  });
});

describe('buildAssemblyAIOptions', () => {
  test('uses the default AssemblyAI speech model fallback without speakers', () => {
    expect(buildAssemblyAIOptions()).toEqual({
      speech_models: DEFAULT_ASSEMBLYAI_SPEECH_MODELS,
      speaker_labels: false,
    });
  });

  test('enables speaker labels when speakers are requested', () => {
    expect(buildAssemblyAIOptions({ speakers: true })).toEqual({
      speech_models: DEFAULT_ASSEMBLYAI_SPEECH_MODELS,
      speaker_labels: true,
    });
  });

  test('returns a fresh speech model array', () => {
    const first = buildAssemblyAIOptions();
    const second = buildAssemblyAIOptions();

    expect(first.speech_models).toEqual(second.speech_models);
    expect(first.speech_models).not.toBe(second.speech_models);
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

describe('getAssemblyAIApiKey', () => {
  test('returns the official AssemblyAI API key env var when present', () => {
    expect(getAssemblyAIApiKey({ ASSEMBLYAI_API_KEY: 'official-key' })).toBe('official-key');
  });

  test('supports accepted AssemblyAI key aliases', () => {
    expect(getAssemblyAIApiKey({ ASSEMBLY_AI_KEY: 'underscore-key' })).toBe('underscore-key');
    expect(getAssemblyAIApiKey({ ASSEMBLYAI_TOKEN: 'token-key' })).toBe('token-key');
  });

  test('prefers aliases in documented order', () => {
    const env = Object.fromEntries(
      ASSEMBLYAI_API_KEY_ENV_VARS.map((envVar) => [envVar, `${envVar}-value`])
    );

    expect(getAssemblyAIApiKey(env)).toBe('ASSEMBLYAI_API_KEY-value');
  });
});

describe('formatAssemblyAITranscript', () => {
  test('returns plain text without speaker labels', () => {
    expect(formatAssemblyAITranscript({ text: 'hello world' })).toBe('hello world');
  });

  test('uses utterances when speaker labels are requested', () => {
    const out = formatAssemblyAITranscript(
      {
        text: 'ignored',
        utterances: [
          { speaker: 'A', text: 'Hello.' },
          { speaker: 'B', text: 'Hi back.' },
        ],
      },
      { speakers: true }
    );

    expect(out).toBe('Speaker A: Hello.\n\nSpeaker B: Hi back.');
  });

  test('falls back to text when speaker labels are requested but utterances are missing', () => {
    expect(formatAssemblyAITranscript({ text: 'fallback' }, { speakers: true })).toBe('fallback');
  });
});

describe('formatTranscript', () => {
  test('returns the raw transcript when no paragraphs and no speakers', () => {
    const out = formatTranscript({ transcript: 'hello world' });
    expect(out).toBe('hello world');
  });

  test('returns empty string when nothing is available', () => {
    expect(formatTranscript({})).toBe('');
  });

  test('joins paragraphs with double newlines when no speakers', () => {
    const paragraphs = [
      { start: 0, sentences: [{ text: 'First sentence.' }, { text: 'Second sentence.' }] },
      { start: 5, sentences: [{ text: 'Third sentence.' }] },
    ];
    const out = formatTranscript({ transcript: 'ignored', paragraphs });
    expect(out).toBe('First sentence. Second sentence.\n\nThird sentence.');
  });

  test('falls back to plain transcript when speakers requested but no words present', () => {
    const out = formatTranscript({
      transcript: 'fallback transcript',
      speakers: true,
      words: [],
    });
    expect(out).toBe('fallback transcript');
  });

  test('falls back to paragraph formatting when speakers requested but no words', () => {
    const paragraphs = [
      { start: 0, sentences: [{ text: 'A.' }] },
      { start: 1, sentences: [{ text: 'B.' }] },
    ];
    const out = formatTranscript({
      transcript: 'plain',
      paragraphs,
      words: [],
      speakers: true,
    });
    expect(out).toBe('A.\n\nB.');
  });

  test('labels each paragraph by speaker found at its start time', () => {
    const paragraphs = [
      { start: 0.0, sentences: [{ text: 'Hi there.' }] },
      { start: 5.0, sentences: [{ text: 'Hello back.' }] },
    ];
    const words = [
      { word: 'Hi', start: 0.0, speaker: 0 },
      { word: 'there', start: 0.5, speaker: 0 },
      { word: 'Hello', start: 5.0, speaker: 1 },
      { word: 'back', start: 5.5, speaker: 1 },
    ];
    const out = formatTranscript({ paragraphs, words, speakers: true });
    expect(out).toBe('Speaker 0: Hi there.\n\nSpeaker 1: Hello back.');
  });

  test('matches words within a 0.1s tolerance of the paragraph start', () => {
    const paragraphs = [{ start: 1.0, sentences: [{ text: 'Hey.' }] }];
    const words = [
      { word: 'Hey', start: 1.05, speaker: 2 },
    ];
    const out = formatTranscript({ paragraphs, words, speakers: true });
    expect(out).toBe('Speaker 2: Hey.');
  });

  test('defaults to speaker 0 when no word is within tolerance of the paragraph start', () => {
    const paragraphs = [{ start: 10.0, sentences: [{ text: 'Lonely.' }] }];
    const words = [{ word: 'elsewhere', start: 50.0, speaker: 1 }];
    const out = formatTranscript({ paragraphs, words, speakers: true });
    expect(out).toBe('Speaker 0: Lonely.');
  });

  test('joins multi-sentence paragraphs into one labeled line', () => {
    const paragraphs = [
      {
        start: 0,
        sentences: [{ text: 'One.' }, { text: 'Two.' }, { text: 'Three.' }],
      },
    ];
    const words = [{ word: 'One', start: 0, speaker: 3 }];
    const out = formatTranscript({ paragraphs, words, speakers: true });
    expect(out).toBe('Speaker 3: One. Two. Three.');
  });

  test('groups consecutive same-speaker words when no paragraphs', () => {
    const words = [
      { word: 'Hello', start: 0, speaker: 0 },
      { word: 'world', start: 0.5, speaker: 0 },
      { word: 'goodbye', start: 1.0, speaker: 1 },
      { word: 'now', start: 1.5, speaker: 1 },
    ];
    const out = formatTranscript({ words, speakers: true });
    expect(out).toBe('Speaker 0: Hello world\n\nSpeaker 1: goodbye now');
  });

  test('alternating speakers produce alternating segments', () => {
    const words = [
      { word: 'A', start: 0, speaker: 0 },
      { word: 'B', start: 1, speaker: 1 },
      { word: 'C', start: 2, speaker: 0 },
      { word: 'D', start: 3, speaker: 1 },
    ];
    const out = formatTranscript({ words, speakers: true });
    expect(out).toBe('Speaker 0: A\n\nSpeaker 1: B\n\nSpeaker 0: C\n\nSpeaker 1: D');
  });

  test('single-word transcript with speakers produces one labeled segment', () => {
    const words = [{ word: 'Hi', start: 0, speaker: 4 }];
    const out = formatTranscript({ words, speakers: true });
    expect(out).toBe('Speaker 4: Hi');
  });

  test('ignores paragraph and word data when speakers flag is false', () => {
    const paragraphs = [{ start: 0, sentences: [{ text: 'P.' }] }];
    const words = [{ word: 'P', start: 0, speaker: 9 }];
    const out = formatTranscript({
      transcript: 'raw',
      paragraphs,
      words,
      speakers: false,
    });
    expect(out).toBe('P.');
  });
});

describe('PRICING', () => {
  test('contains entries for all advertised models', () => {
    expect(PRICING).toHaveProperty('nova-2');
    expect(PRICING).toHaveProperty('nova-3');
    expect(PRICING).toHaveProperty('enhanced');
    expect(PRICING).toHaveProperty('whisper');
    expect(PRICING).toHaveProperty('nova-2-whisper');
    expect(PRICING).toHaveProperty('nova-3-whisper');
  });

  test('all entries are positive numbers', () => {
    for (const [model, price] of Object.entries(PRICING)) {
      expect(typeof price).toBe('number');
      expect(price).toBeGreaterThan(0);
    }
  });

  test('default model is registered in PRICING', () => {
    expect(PRICING).toHaveProperty(DEFAULT_MODEL);
  });
});
