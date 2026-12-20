import { command, failedRow, failure } from './errors.js';
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { glob } from 'glob';
import { deriveOutputPath } from './lib.js';
import { checkExportLabels, render } from './formats.js';
import { durationMs, planParts } from './media.js';
import { GATEWAY_MODEL, PRICE_PER_MINUTE, readTranscript, transcribeWithGateway } from './gateway.js';

function markerFor(text) {
  return path.join(path.dirname(text), '.' + path.basename(text, '.txt') + '.source');
}

async function fingerprint(input, signal) {
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(input, { signal })) hash.update(chunk);
  return createHash('sha256').update(input).digest('hex') + ':' + hash.digest('hex');
}

function checkSource(marker, source, force) {
  if (!marker || !fs.existsSync(marker)) return;
  const stored = fs.readFileSync(marker, 'utf8');
  if (stored.split(':')[0] !== source.split(':')[0]) {
    throw failure('output_collision', `Output collision at ${marker}. Choose another output directory.`);
  }
  if (!force && stored !== source) {
    throw failure('source_changed', 'Recording changed. Choose another output directory or use --force to replace existing exports.');
  }
}

export async function planJobs(options) {
  const inputs = new Set();
  for (const pattern of options.filePatterns) {
    const files = fs.existsSync(pattern) && fs.statSync(pattern).isFile()
      ? [pattern] : await glob(pattern, {
        nodir: true, signal: options.signal, windowsPathsNoEscape: process.platform === 'win32',
      });
    if (!files.length) throw failure('no_matching_files', `No matching files found for ${pattern}`);
    for (const file of files) inputs.add(fs.realpathSync(file));
  }

  let outputDir = options.outputDir;
  if (outputDir && fs.existsSync(outputDir)) {
    if (!fs.statSync(outputDir).isDirectory()) throw failure('invalid_output_directory', `Not a directory: ${outputDir}`);
    outputDir = fs.realpathSync(outputDir);
  }
  const reserved = new Set([...inputs].map(file => file.toLowerCase()));
  const jobs = [];
  for (const input of inputs) {
    const fromRaw = input.endsWith('.transcript.raw.json');
    const sourceText = fromRaw ? input.slice(0, -'.transcript.raw.json'.length) + '.txt' : deriveOutputPath(input);
    const text = outputDir ? path.join(outputDir, path.basename(sourceText)) : sourceText;
    const destination = text.slice(0, -4) + '.transcript.raw.json';
    const adjacent = sourceText.slice(0, -4) + '.transcript.raw.json';
    const reuseAdjacent = !fromRaw && !options.force && destination !== adjacent &&
      !fs.existsSync(destination) && fs.existsSync(adjacent);
    const raw = fromRaw ? input : reuseAdjacent ? adjacent : destination;
    const external = text !== sourceText;
    const marker = fromRaw && !external ? null : markerFor(text);
    const outputs = (options.formats ?? ['txt']).map(format => ({
      format, file: text.slice(0, -4) + '.' + format,
    }));
    const targets = outputs.map(output => output.file);
    if (!fromRaw) targets.push(destination);
    if (marker) targets.push(marker);
    for (const file of targets) {
      const key = file.toLowerCase();
      if (reserved.has(key)) throw failure('output_collision', `Output collision at ${file}. Rename the recordings.`);
      reserved.add(key);
      const stat = fs.lstatSync(file, { throwIfNoEntry: false });
      if (stat && !stat.isFile()) throw failure('unsafe_path', `Unsafe output path: ${file}`);
    }
    if (external && !fs.existsSync(marker) && targets.some(file => fs.existsSync(file))) {
      throw failure('output_collision', `Output collision at ${text}. Choose another output directory.`);
    }
    options.progress?.(`Preparing ${input}`);
    const source = marker ? await fingerprint(input, options.signal) : null;
    checkSource(marker, source, options.force);
    if (reuseAdjacent) {
      if (!fs.lstatSync(raw).isFile()) throw failure('unsafe_path', `Unsafe response path: ${raw}`);
      checkSource(markerFor(sourceText), source, false);
    }
    jobs.push({ input, text, raw, fromRaw, marker, source, outputs, external, checkSiblings: !external || reuseAdjacent });
  }
  for (const job of jobs) {
    job.action = decide(job, options);
    if (job.action === 'render') {
      options.progress?.(`Validating local exports from ${job.raw}`);
      const result = readTranscript(JSON.parse(fs.readFileSync(job.raw, 'utf8')), options);
      job.local = {
        duration: result.duration, warnings: result.warnings, costInfo: result.costInfo,
        rendered: renderPending(job, result, options),
      };
    }
  }
  for (const job of jobs) {
    if (job.action !== 'transcribe') continue;
    const duration = await durationMs(job.input, options.signal);
    const checkpoint = checkpointFor(job, options);
    const parts = planParts(duration, checkpoint);
    const chunks = parts.filter(part => part.saved)
      .map(part => ({ offsetMilliseconds: part.start, response: part.saved }));
    if (chunks.length === parts.length || chunks.some(chunk => chunk.response.text.trim())) {
      const saved = readTranscript({ chunks }, options);
      renderPending(job, saved, options);
    }
    job.audio = { duration, checkpoint, parts };
  }
  return jobs;
}

function decide({ input, text, raw, fromRaw, outputs, checkSiblings }, options) {
  if (checkSiblings && !fromRaw && (fs.existsSync(text) || fs.existsSync(raw))) {
    const dir = path.dirname(input);
    const sibling = fs.readdirSync(dir).some(name =>
      /\.(mp3|wav|flac|opus|ogg|aac|m4[abv]|mp4|mov|webm|mkv|avi|aiff?|wma)$/i.test(name) &&
      path.join(dir, name) !== input &&
      deriveOutputPath(name).toLowerCase() === path.basename(text).toLowerCase());
    if (sibling) throw failure('output_collision', `Possible output collision for ${input}. Rename the recordings.`);
  }
  if (options.force) {
    if (!fromRaw && !options.rawJson && fs.existsSync(raw)) {
      throw failure('stale_response', `Move ${raw} first or choose a new directory to avoid stale JSON.`);
    }
    return fromRaw ? 'render' : 'transcribe';
  }
  const existing = outputs.filter(output => fs.existsSync(output.file));
  for (const { file, format } of existing) {
    const content = fs.readFileSync(file, 'utf8').trim();
    if (!checkExportLabels(file, format, content, options.speakers)) {
      throw Object.assign(new Error(`Missing speaker labels in ${file}. Keep it and check the raw response before retranscribing.`),
        { reason: 'missing_speaker_labels', next: [command(['transcribe', '--dry-run', '--force', '--speakers', '--', input])] });
    }
  }
  if (existing.length === outputs.length) return 'skip';
  if (fs.existsSync(raw)) return 'render';
  if (existing.length || fs.existsSync(text)) {
    throw failure('missing_raw_response', `Missing raw response. Use --force for a new transcription of ${input}.`);
  }
  return 'transcribe';
}

function publish(file, contents, replace = false) {
  const temp = path.join(path.dirname(file), `.transcribe-${randomUUID()}`);
  try {
    fs.writeFileSync(temp, contents, { flag: 'wx', mode: 0o600 });
    if (replace) fs.renameSync(temp, file);
    else fs.linkSync(temp, file);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

/**
 * Check every pending destination before the batch starts. Only real runs
 * can test the filesystem's support for publishing by hard link or rename.
 */
export function prepareOutputs(jobs, { dryRun, force }) {
  const dirs = new Set(jobs.filter(job => job.action !== 'skip').map(job => path.dirname(job.text)));
  for (const dir of dirs) {
    try {
      if (dryRun) {
        let parent = dir;
        while (parent !== path.dirname(parent) && !fs.lstatSync(parent, { throwIfNoEntry: false })) {
          parent = path.dirname(parent);
        }
        if (!fs.statSync(parent).isDirectory()) {
          throw failure('invalid_output_directory', `Not a directory: ${parent}`, { remote: 'none' });
        }
        fs.accessSync(parent, fs.constants.W_OK | fs.constants.X_OK);
      } else {
        fs.mkdirSync(dir, { recursive: true });
        const probe = path.join(dir, `.transcribe-${randomUUID()}`);
        publish(probe, 'x', force);
        fs.unlinkSync(probe);
      }
    } catch (error) {
      if (error.reason) throw error;
      throw failure('invalid_output_directory',
        `Cannot write transcripts in ${dir} (${error.code}). Choose a writable --output-dir.`, { remote: 'none' });
    }
  }
}

function checkpointFor(job, options) {
  if (!options.rawJson || options.force || job.action !== 'transcribe') return null;
  const key = createHash('sha256').update(JSON.stringify([
    GATEWAY_MODEL, job.source, options.speakers, options.keyterms ?? [],
  ])).digest('hex');
  const file = path.join(path.dirname(job.text), `.transcribe-${key}.partial.json`);
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (stat && !stat.isFile()) throw failure('unsafe_path', `Unsafe checkpoint: ${file}`);
  const parts = stat ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
  let written = Boolean(stat);
  return {
    parts,
    save(id, part) {
      parts[id] = part;
      publish(file, JSON.stringify(parts), written);
      written = true;
    },
    clear() {
      if (written) fs.rmSync(file, { force: true });
    },
  };
}

function renderPending(job, result, options) {
  return job.outputs.filter(({ file }) => options.force || !fs.existsSync(file))
    .map(({ format, file }) => ({ file, contents: render(format, result, options.speakers) }));
}

export function previewJob(job, options) {
  const { input, outputs, raw, action, local } = job;
  const files = outputs.map(output => output.file);
  const upload = action === 'transcribe';
  if (upload ? options.rawJson : fs.existsSync(raw)) files.push(raw);
  const changes = files.map(file => {
    if (file === raw && !upload) return { file, action: local ? 'read' : 'keep' };
    if (!fs.existsSync(file)) return { file, action: 'create' };
    return { file, action: options.force ? 'replace' : 'keep' };
  });
  const plan = { input, action, files, changes, duration: local?.duration ?? 0, cost: 0, warnings: local?.warnings ?? [] };
  if (!upload) {
    if (local) plan.model = local.costInfo.model;
    return plan;
  }
  const { duration, parts } = job.audio;
  const remaining = parts.filter(part => !part.saved);
  const uploadSeconds = remaining.reduce((total, part) => total + part.length, 0) / 1000;
  return {
    ...plan, model: GATEWAY_MODEL, duration: duration / 1000,
    resumedParts: parts.length - remaining.length, uploadSeconds,
    cost: uploadSeconds / 60 * PRICE_PER_MINUTE,
  };
}

export async function runJob(job, options, secret) {
  const { input, raw, action, outputs } = job;
  const files = outputs.map(output => output.file);
  const row = { input, action, files, cost: 0, duration: 0, warnings: [] };
  if (action === 'skip') {
    if (fs.existsSync(raw)) files.push(raw);
    return row;
  }

  const local = action === 'render';
  const result = job.local ?? await transcribeWithGateway(input, options, secret, job.audio);
  options.progress?.(`Saving exports for ${input}`);
  const saved = [];
  const outcome = {
    ...row, duration: result.duration, warnings: result.warnings,
    cost: local ? 0 : result.costInfo.estimatedCost, model: result.costInfo.model,
    debug: result.debugMetadata,
  };
  try {
    if (job.marker && !options.force && !fs.existsSync(job.marker) && (!local || job.external)) {
      publish(job.marker, job.source);
    }
    const saveRaw = !local && options.rawJson;
    const saveResponse = () => {
      publish(raw, JSON.stringify(result.rawResponse, null, 2) + '\n', options.force);
      saved.push(raw);
      job.audio.checkpoint?.clear();
    };
    if (saveRaw && !options.force) saveResponse();
    const rendered = job.local?.rendered ?? renderPending(job, result, options);
    if (saveRaw && options.force) saveResponse();
    for (const { file, contents } of rendered) {
      publish(file, contents, options.force);
      saved.push(file);
    }
    if (job.marker && options.force) publish(job.marker, job.source, true);
    if (local || saveRaw) files.push(raw);
    return outcome;
  } catch (error) {
    return failedRow({ ...outcome, files: saved }, error);
  }
}
