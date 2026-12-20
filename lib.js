import { config as loadEnv } from 'dotenv';
import os from 'os';
import path from 'path';

// Deepgram pricing information (as of March 2025)
export const PRICING = {
  // Standard models
  'nova-2': 0.0043,
  'nova-2-whisper': 0.0059,
  'enhanced': 0.015,
  'whisper': 0.0209,

  // Premium models
  'nova-3': 0.0069,
  'nova-3-whisper': 0.0097,
};

// AssemblyAI pricing information (as of July 2026)
export const ASSEMBLYAI_PRICING = {
  'universal-3-5-pro': 0.21 / 60,
  'universal-2': 0.15 / 60,
  speakerDiarization: 0.02 / 60,
};

export const DEFAULT_MODEL = 'nova-3';
export const DEFAULT_DIARIZE_MODEL = 'latest';
export const DEFAULT_PROVIDER = 'gateway';
export const DEFAULT_ASSEMBLYAI_MODEL = 'universal-3-5-pro';
export const DEFAULT_ASSEMBLYAI_BASE_URL = 'https://api.assemblyai.com';
export const DEFAULT_ASSEMBLYAI_SPEECH_MODELS = [
  DEFAULT_ASSEMBLYAI_MODEL,
  'universal-2',
];
export const ASSEMBLYAI_API_KEY_ENV_VARS = [
  'ASSEMBLYAI_API_KEY',
  'ASSEMBLY_AI_KEY',
  'ASSEMBLYAI_TOKEN',
];

const PROVIDER_ALIASES = {
  gateway: 'gateway',
  deepgram: 'deepgram',
  dg: 'deepgram',
  assembly: 'assembly',
  assemblyai: 'assembly',
  aai: 'assembly',
};

const ENABLED_PROVIDERS = new Set(['gateway']);

export function normalizeProvider(provider) {
  const normalized = String(provider || DEFAULT_PROVIDER).trim().toLowerCase();

  if (!Object.hasOwn(PROVIDER_ALIASES, normalized)) {
    throw new Error(`Unsupported provider "${provider}". Use "gateway" for MAI-Transcribe-2.5.`);
  }

  const providerName = PROVIDER_ALIASES[normalized];
  if (!ENABLED_PROVIDERS.has(providerName)) {
    throw new Error(`Provider "${provider}" is disabled. Use "gateway" for MAI-Transcribe-2.5.`);
  }

  return providerName;
}

export function parseArgs(args) {
  const options = {
    speakers: false,
    rawJson: true,
    version: false,
    provider: DEFAULT_PROVIDER,
    filePatterns: [],
  };

  for (let index = 0; index < args.length; index++) {
    const arg = args[index];

    if (arg === '--speakers') {
      options.speakers = true;
    } else if (arg === '--raw-json' || arg === '--no-raw-json') {
      options.rawJson = arg === '--raw-json';
    } else if (arg === '--keyterm') {
      const term = args[++index]?.trim();
      if (!term || term.startsWith('--')) {
        throw new Error('--keyterm requires a word or phrase.');
      }
      (options.keyterms ??= []).push(term);
    } else if (arg === '--version') {
      options.version = true;
    } else if (arg === '--provider') {
      const provider = args[index + 1];
      if (!provider || provider.startsWith('--')) {
        throw new Error('--provider requires a value: "gateway".');
      }
      options.provider = normalizeProvider(provider);
      index++;
    } else if (arg.startsWith('--provider=')) {
      const provider = arg.slice('--provider='.length);
      if (!provider) {
        throw new Error('--provider requires a value: "gateway".');
      }
      options.provider = normalizeProvider(provider);
    } else {
      options.filePatterns.push(arg);
    }
  }

  return options;
}

export function deriveOutputPath(inputFilePath) {
  return `${inputFilePath.replace(/\.[^/.]+$/, '')}.txt`;
}

export function calculateCost(durationInSeconds, modelInfo) {
  let modelName = null;

  if (modelInfo) {
    const modelKey = Object.keys(modelInfo)[0];
    if (modelKey && modelInfo[modelKey]) {
      const modelData = modelInfo[modelKey];
      modelName = modelData.arch || modelData.name;

      if (modelName && modelName.includes('nova')) {
        if (modelName.includes('nova-2')) modelName = 'nova-2';
        else if (modelName.includes('nova-3')) modelName = 'nova-3';
      }
    }
  }

  const pricePerMinute = modelName && PRICING[modelName]
    ? PRICING[modelName]
    : PRICING[DEFAULT_MODEL];

  const durationInMinutes = durationInSeconds / 60;
  const estimatedCost = durationInMinutes * pricePerMinute;

  return {
    model: modelName || 'unknown',
    pricePerMinute,
    durationInMinutes,
    estimatedCost,
  };
}

export function buildDeepgramOptions({ speakers = false } = {}) {
  const options = {
    model: DEFAULT_MODEL,
    smart_format: true,
    punctuate: true,
  };

  if (speakers) {
    options.diarize_model = DEFAULT_DIARIZE_MODEL;
  }

  return options;
}

export function buildAssemblyAIOptions({ speakers = false } = {}) {
  return {
    speech_models: [...DEFAULT_ASSEMBLYAI_SPEECH_MODELS],
    speaker_labels: speakers,
  };
}

function normalizeAssemblyAIModelName(modelName) {
  if (!modelName) return null;

  const normalized = String(modelName).toLowerCase();

  if (normalized.includes('universal-2')) return 'universal-2';
  if (normalized.includes('universal-3')) return DEFAULT_ASSEMBLYAI_MODEL;

  return modelName;
}

export function calculateAssemblyAICost(
  durationInSeconds,
  modelName,
  { speakers = false } = {}
) {
  const normalizedModel = normalizeAssemblyAIModelName(modelName);
  const model = normalizedModel || DEFAULT_ASSEMBLYAI_MODEL;
  const basePricePerMinute = ASSEMBLYAI_PRICING[model] ||
    ASSEMBLYAI_PRICING[DEFAULT_ASSEMBLYAI_MODEL];
  const speakerPricePerMinute = speakers ? ASSEMBLYAI_PRICING.speakerDiarization : 0;
  const pricePerMinute = basePricePerMinute + speakerPricePerMinute;
  const durationInMinutes = durationInSeconds / 60;
  const estimatedCost = durationInMinutes * pricePerMinute;

  return {
    model,
    pricePerMinute,
    durationInMinutes,
    estimatedCost,
  };
}

export function getAssemblyAIApiKey(env = process.env) {
  for (const envVar of ASSEMBLYAI_API_KEY_ENV_VARS) {
    if (env[envVar]) return env[envVar];
  }

  return null;
}

export function formatAssemblyAITranscript(
  { text = '', utterances = [] } = {},
  { speakers = false } = {}
) {
  if (speakers && Array.isArray(utterances) && utterances.length > 0) {
    return utterances
      .map((utterance) => `Speaker ${utterance.speaker}: ${utterance.text}`)
      .join('\n\n');
  }

  return text || '';
}

export function loadCliEnv(
  cliDirectory,
  { homeEnvPath = path.join(os.homedir(), '.env.local') } = {}
) {
  const projectResult = loadEnv({ path: path.join(cliDirectory, '.env') });
  const homeResult = loadEnv({ path: homeEnvPath });

  return {
    parsed: {
      ...(homeResult.parsed || {}),
      ...(projectResult.parsed || {}),
    },
    project: projectResult,
    home: homeResult,
  };
}

function findSpeakerForParagraph(paragraph, words) {
  for (const word of words) {
    if (Math.abs(word.start - paragraph.start) < 0.1) {
      return word.speaker;
    }
  }
  return 0;
}

function groupWordsBySpeaker(words) {
  const segments = [];
  let currentSpeaker = null;
  let currentText = '';

  for (const word of words) {
    if (currentSpeaker !== word.speaker) {
      if (currentText) {
        segments.push({ speaker: currentSpeaker, text: currentText.trim() });
      }
      currentSpeaker = word.speaker;
      currentText = word.word;
    } else {
      currentText += ' ' + word.word;
    }
  }

  if (currentText) {
    segments.push({ speaker: currentSpeaker, text: currentText.trim() });
  }

  return segments;
}

function paragraphText(paragraph) {
  return paragraph.sentences.map((s) => s.text).join(' ');
}

export function formatTranscript({
  transcript = '',
  paragraphs = [],
  words = [],
  speakers = false,
}) {
  if (speakers && words.length > 0) {
    if (paragraphs.length > 0) {
      return paragraphs
        .map((p) => `Speaker ${findSpeakerForParagraph(p, words)}: ${paragraphText(p)}`)
        .join('\n\n');
    }

    return groupWordsBySpeaker(words)
      .map((s) => `Speaker ${s.speaker}: ${s.text}`)
      .join('\n\n');
  }

  if (paragraphs.length > 0) {
    return paragraphs.map(paragraphText).join('\n\n');
  }

  return transcript;
}
