import { config as loadEnv } from 'dotenv';
import os from 'os';
import path from 'path';

export const DEFAULT_PROVIDER = 'gateway';
export function normalizeProvider(provider) {
  const normalized = String(provider || DEFAULT_PROVIDER).trim().toLowerCase();

  if (normalized !== DEFAULT_PROVIDER) {
    throw new Error(`Unsupported provider "${provider}". Use "gateway" for MAI-Transcribe-2.5.`);
  }
  return normalized;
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
    } else if (arg === '--format') {
      const formats = (args[++index] ?? '').split(',');
      if (formats.some(value => !['txt', 'md', 'srt', 'vtt'].includes(value))) {
        throw new Error('--format expects txt, md, srt or vtt.');
      }
      options.formats = [...new Set([...(options.formats ?? []), ...formats])];
    } else if (arg === '--json') {
      options.json = true;
    } else if (arg === '--dry-run') {
      options.dryRun = true;
    } else if (arg === '--force') {
      options.force = true;
    } else if (arg === '--output-dir') {
      const dir = args[++index];
      if (!dir || dir.startsWith('--')) throw new Error('--output-dir requires a directory.');
      options.outputDir = path.resolve(dir);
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
