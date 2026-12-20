import { parseArgs as tokenize } from 'node:util';
import fs from 'node:fs';
import { parse } from 'dotenv';
import os from 'os';
import path from 'path';

export const DEFAULT_PROVIDER = 'gateway';
export function normalizeProvider(provider) {
  const normalized = String(provider || DEFAULT_PROVIDER).trim().toLowerCase();

  if (normalized !== DEFAULT_PROVIDER) {
    throw usageError(`Unsupported provider "${provider}". Use "gateway" for MAI-Transcribe-2.5.`);
  }
  return normalized;
}

export const options = {
  profile: { type: 'string', hint: 'name', description: 'Use a saved credential instead of the default key' },
  provider: { type: 'string', values: ['gateway'], default: 'gateway', description: 'Use Microsoft MAI-Transcribe-2.5' },
  speakers: { type: 'boolean', default: false, description: 'Label speaker turns' },
  'raw-json': { type: 'boolean', default: true, description: 'Save the response with word timestamps' },
  'no-raw-json': { type: 'boolean', description: 'Skip saving the raw response' },
  keyterm: { type: 'string', multiple: true, hint: 'phrase', description: 'Supply a vocabulary hint' },
  format: { type: 'string', multiple: true, hint: 'list', values: ['txt', 'md', 'srt', 'vtt'], default: ['txt'], description: 'Select comma-separated export formats' },
  json: { type: 'boolean', description: 'Print one JSON report' },
  'dry-run': { type: 'boolean', description: 'Preview uploads, local work and cost without writes' },
  force: { type: 'boolean', description: 'Replace outputs. Media inputs incur a new request' },
  'output-dir': { type: 'string', hint: 'dir', description: 'Write transcripts to this directory' },
  version: { type: 'boolean', short: 'v', description: 'Print the CLI version' },
  help: { type: 'boolean', short: 'h', description: 'Show usage' },
};

function distance(a, b) {
  if (Math.abs(a.length - b.length) > 2) return Infinity;
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 0; i < a.length; i++) {
    const row = [i + 1];
    for (let j = 0; j < b.length; j++) {
      row.push(Math.min(row[j] + 1, previous[j + 1] + 1, previous[j] + Number(a[i] !== b[j])));
    }
    previous = row;
  }
  return previous[b.length];
}

function usageError(message, reason = 'invalid_option') {
  return Object.assign(new Error(message), { reason, usage: true });
}

export function parseArgs(args, provider) {
  const { tokens, positionals } = tokenize({ args, options, strict: false, tokens: true, allowPositionals: true });
  const result = { speakers: options.speakers.default, rawJson: options['raw-json'].default, version: false, filePatterns: positionals };
  for (const { kind, name, rawName, value, inlineValue } of tokens) {
    if (kind !== 'option') continue;
    if (!Object.hasOwn(options, name)) {
      const [best] = Object.keys(options).sort((a, b) => distance(name, a) - distance(name, b));
      const hint = distance(name, best) <= 2 ? ` Did you mean --${best}?` : '';
      throw usageError(`Unknown option ${rawName}.${hint}`, 'unknown_option');
    }
    const spec = options[name];
    if (spec.type === 'boolean') {
      if (value !== undefined && !['true', 'false'].includes(value)) throw usageError(`${rawName} expects true or false.`);
      const enabled = value !== 'false';
      if (name === 'no-raw-json') result.rawJson = !enabled;
      else result[name.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())] = enabled;
      continue;
    }
    if (!value?.trim() || (!inlineValue && value.startsWith('-'))) throw usageError(`${rawName} requires a value.`);
    if (name === 'profile') result.profile = value;
    else if (name === 'format') {
      const formats = value.split(',').map(item => item.trim());
      if (formats.some(item => !spec.values.includes(item))) throw usageError(`--format expects ${spec.values.join(', ')}.`);
      result.formats = [...new Set([...(result.formats ?? []), ...formats])];
    } else if (name === 'keyterm') (result.keyterms ??= []).push(value.trim());
    else if (name === 'output-dir') result.outputDir = path.resolve(value);
    else if (name === 'provider') result.provider = normalizeProvider(value);
  }
  result.provider ??= normalizeProvider(result.version ? undefined : provider);
  return result;
}

export function diagnosticCommand(args) {
  const { tokens, positionals } = tokenize({ args, options, strict: false, tokens: true, allowPositionals: true });
  const first = tokens.find(token => token.kind !== 'option');
  if (first?.kind !== 'positional' || !['doctor', 'auth'].includes(first.value)) return null;
  const command = positionals.join(' ');
  if (!['doctor', 'auth', 'auth status', 'auth login', 'auth switch', 'auth logout', 'auth revoke'].includes(command) ||
      (command === 'auth' && !outputMode(args).help)) {
    throw usageError('Usage: transcribe auth <login|status|switch|logout|revoke> [--profile name] [--json]');
  }
  let name;
  for (const token of tokens) {
    if (token.kind === 'positional') continue;
    if (token.name === 'profile' && !name && token.value?.trim() && !token.value.startsWith('-')) {
      name = token.value;
    } else if (!['help', 'json'].includes(token.name) ||
        (token.value !== undefined && !['true', 'false'].includes(token.value))) {
      throw usageError(`Usage: transcribe ${command} [--profile name] [--json] [--help]`);
    }
  }
  return { command, name };
}

export function outputMode(args) {
  const { values } = tokenize({ args, strict: false, options: { help: options.help, json: options.json } });
  return { help: [true, 'true'].includes(values.help), json: [true, 'true'].includes(values.json) };
}

export function deriveOutputPath(inputFilePath) {
  return `${inputFilePath.replace(/\.[^/.]+$/, '')}.txt`;
}

export function logDirectory() {
  if (process.env.TRANSCRIBE_LOG_DIR) return path.resolve(process.env.TRANSCRIBE_LOG_DIR);
  const home = os.homedir();
  if (process.platform === 'darwin') return path.join(home, 'Library', 'Logs', 'transcribe');
  if (process.platform === 'win32') {
    return path.join(process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'transcribe', 'logs');
  }
  const state = process.env.XDG_STATE_HOME;
  return path.join(state && path.isAbsolute(state) ? state : path.join(home, '.local', 'state'), 'transcribe', 'logs');
}

function readSettings(file) {
  try {
    return parse(fs.readFileSync(file));
  } catch (error) {
    if (['ENOENT', 'EACCES', 'EPERM', 'EISDIR'].includes(error.code)) return {};
    throw error;
  }
}

export function loadCliEnv(cliDirectory, env = process.env) {
  const local = readSettings(path.join(cliDirectory, '.env'));
  for (const name of ['TRANSCRIBE_LOG_DIR', 'TRANSCRIBE_PROVIDER', 'DEBUG_LOGS']) {
    if (local[name] !== undefined) env[name] ??= local[name];
  }
  if (env.AI_GATEWAY_API_KEY !== undefined) return { keySource: 'environment', secret: env.AI_GATEWAY_API_KEY };
  if (local.AI_GATEWAY_API_KEY !== undefined) return { keySource: 'CLI .env', secret: local.AI_GATEWAY_API_KEY };
  return { keySource: null };
}

export function configuredKey(config) {
  if (config.keySource || process.env.TRANSCRIBE_HOME_ENV === '0') return config;
  const secret = readSettings(path.join(os.homedir(), '.env.local')).AI_GATEWAY_API_KEY;
  if (!secret) return config;
  return {
    keySource: '~/.env.local', secret,
    warning: 'Using AI_GATEWAY_API_KEY from ~/.env.local. Before v3, run transcribe auth login or export the key through your secret manager.',
  };
}
