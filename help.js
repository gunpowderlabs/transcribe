import { options } from './lib.js';

const definitions = Object.entries(options).map(([name, spec]) => ({
  name: '--' + name,
  multiple: false,
  ...spec,
  ...(spec.short && { short: '-' + spec.short }),
}));

const summary = 'Transcribe media with Microsoft MAI-Transcribe-2.5 or export saved responses locally.';
export const commands = {
  'auth login': {
    path: 'transcribe auth login',
    summary: 'Sign in with Vercel or save an existing Gateway key.',
    usage: 'Usage: transcribe auth login [--profile name] [--json] [--help]\nChoose a Vercel team and budget, or enter a key privately. For automation set AI_GATEWAY_API_KEY.',
  },
  'auth status': {
    path: 'transcribe auth status',
    summary: 'Verify the Gateway key online without uploading audio.',
    usage: 'Usage: transcribe auth status [--profile name] [--json] [--help]\nVerify the active key with a read-only Gateway request. No audio is sent.',
    resultSchema: { ok: true, status: 'ok', authenticated: true, keySource: 'string', profile: 'string?', account: 'string?', team: 'string?' },
  },
  doctor: {
    path: 'transcribe doctor',
    summary: 'Check the local installation and key presence offline.',
    usage: 'Usage: transcribe doctor [--profile name] [--json] [--help]\nCheck Node.js, FFmpeg, ffprobe, provider, key presence and log access offline.',
    resultSchema: { ok: 'boolean', status: ['ok', 'action_required'], keySource: 'string or null', profile: 'string?',
      checks: { items: { name: 'string', status: ['pass', 'fail', 'warn'], message: 'string' } } },
  },
};

const usage = [
  'Usage: transcribe [options] <file-or-glob>...',
  summary, '',
  ...Object.values(commands).map(cmd => '  ' + cmd.path.padEnd(26) + cmd.summary),
  '',
  ...definitions.map(option => {
    const alias = option.short ? option.short + ', ' : '    ';
    const hint = option.hint ? ` <${option.hint}>` : option.values?.length === 1 ? ' ' + option.values[0] : '';
    const label = (alias + option.name + hint).padEnd(26);
    const notes = [
      option.values?.length > 1 && option.values.join(', '),
      option.default !== undefined && `default: ${option.default}`,
      option.multiple && 'repeatable',
    ].filter(Boolean);
    return `  ${label}${option.description}` + (notes.length ? ` (${notes.join(' · ')})` : '');
  }),
  '',
  'Examples',
  '  transcribe --speakers call.mp3',
  '  transcribe --dry-run --json "calls/*.mp3"',
  '  transcribe --format md,srt,vtt call.transcript.raw.json',
  '',
  'Use -- before filenames that start with a dash or match a command. Use --name=value or --name value.',
  'Existing exports are preserved unless forced. Forcing media can incur charges.',
  'Forcing a saved response replaces selected exports locally.',
  'JSON reports go to stdout on success or partial work and stderr on complete failure.',
  'Set TRANSCRIBE_COMPAT=1 for v1 streams and usage exit codes.',
].join('\n');

const errorSchema = {
  status: ['action_required', 'error'], reason: 'string', message: 'string', retryable: 'boolean',
  next: { items: { command: 'string', argv: 'string[]' } },
  requestId: 'string?', retryAfter: 'seconds?', data: { httpStatus: 'number?', remote: 'string?', completedParts: 'number?' },
};

export const help = {
  path: 'transcribe', summary, usage, commands, options: definitions,
  arguments: [{ name: 'file-or-glob', required: true, multiple: true, type: 'path or glob' }],
  resultSchema: {
    ok: 'boolean', status: ['ok', 'partial', 'error'], dryRun: 'boolean', totalCost: 'USD or null',
    logFile: 'path or null',
    results: { items: {
      input: 'path', action: ['transcribe', 'render', 'skip', 'failed'], files: 'path[]',
      duration: 'seconds', cost: 'USD or null', warnings: 'string[]', model: 'string?',
      changes: { optional: true, items: { file: 'path', action: ['create', 'replace', 'keep', 'read'] } },
      resumedParts: 'integer?', uploadSeconds: 'seconds?', error: 'string?', problem: 'errorSchema?',
    } },
  },
  errorSchema,
  exitCodes: { 0: 'success', 1: 'failure or partial result', 2: 'usage error', 130: 'canceled by user', 129: 'SIGHUP', 143: 'SIGTERM' },
};
