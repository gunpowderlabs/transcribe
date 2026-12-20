import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { glob } from 'glob';
import { deriveOutputPath } from './lib.js';
import { readTranscript, transcribeWithGateway } from './gateway.js';

export async function planJobs(options) {
  const inputs = new Set();
  for (const pattern of options.filePatterns) {
    const files = fs.existsSync(pattern) && fs.statSync(pattern).isFile()
      ? [pattern] : await glob(pattern, { nodir: true });
    if (!files.length) throw new Error(`No matching files found for ${pattern}`);
    for (const file of files) inputs.add(fs.realpathSync(file));
  }

  const reserved = new Set([...inputs].map(file => file.toLowerCase()));
  const jobs = [];
  for (const input of inputs) {
    const fromRaw = input.endsWith('.transcript.raw.json');
    const text = fromRaw ? input.slice(0, -'.transcript.raw.json'.length) + '.txt' : deriveOutputPath(input);
    const raw = text.slice(0, -4) + '.transcript.raw.json';
    for (const file of fromRaw ? [text] : [text, raw]) {
      const key = file.toLowerCase();
      if (reserved.has(key)) throw new Error(`Output collision at ${file}. Rename the recordings.`);
      reserved.add(key);
      const stat = fs.lstatSync(file, { throwIfNoEntry: false });
      if (stat && !stat.isFile()) throw new Error(`Unsafe output path: ${file}`);
    }
    jobs.push({ input, text, raw, fromRaw });
  }
  return jobs.map(job => ({ ...job, action: decide(job) }));
}

function decide({ input, text, raw, fromRaw }) {
  if (!fromRaw && (fs.existsSync(text) || fs.existsSync(raw))) {
    const dir = path.dirname(input);
    const sibling = fs.readdirSync(dir).some(name =>
      /\.(mp3|wav|flac|opus|ogg|aac|m4[abv]|mp4|mov|webm|mkv|avi|aiff?|wma)$/i.test(name) &&
      path.join(dir, name) !== input &&
      deriveOutputPath(name).toLowerCase() === path.basename(text).toLowerCase());
    if (sibling) throw new Error(`Possible output collision for ${input}. Rename the recordings.`);
  }
  if (fs.existsSync(text)) {
    if (!fs.readFileSync(text, 'utf8').trim()) throw new Error(`Empty transcript: ${text}. Review before retrying.`);
    return 'skip';
  }
  if (fs.existsSync(raw)) return 'render';
  return 'transcribe';
}

function publish(file, contents) {
  const temp = path.join(path.dirname(file), `.transcribe-${randomUUID()}`);
  try {
    fs.writeFileSync(temp, contents, { flag: 'wx', mode: 0o600 });
    fs.linkSync(temp, file);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

export async function runJob(job, options) {
  const { input, text, raw, action } = job;
  const files = [text];
  const row = { input, action, files, cost: 0, duration: 0, warnings: [] };
  if (action === 'skip') {
    if (fs.existsSync(raw)) files.push(raw);
    return row;
  }

  const local = action === 'render';
  const result = local
    ? readTranscript(JSON.parse(fs.readFileSync(raw, 'utf8')), options)
    : await transcribeWithGateway(input, options, process.env.AI_GATEWAY_API_KEY);
  if (local) {
    files.push(raw);
  } else if (options.rawJson) {
    publish(raw, JSON.stringify(result.rawResponse, null, 2) + '\n');
    files.push(raw);
  }
  publish(text, result.formattedText);
  return {
    ...row, duration: result.duration, warnings: result.warnings,
    cost: local ? 0 : result.costInfo.estimatedCost, model: result.costInfo.model,
    debug: result.debugMetadata,
  };
}
