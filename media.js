import { failure } from './errors.js';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const types = { '.flac': 'audio/flac', '.mp3': 'audio/mpeg', '.opus': 'audio/ogg', '.wav': 'audio/wav' };
const maxBytes = 64 * 1024 * 1024;
const hour = 3_600_000;

export async function durationMs(file, signal) {
  const { stdout } = await run('ffprobe', [
    '-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=duration:format=duration',
    '-of', 'json', path.resolve(file),
  ], { signal }).catch(error => {
    signal?.throwIfAborted();
    if (error.code === 'ENOENT') throw failure('missing_tool', 'Install ffprobe to check recordings.');
    throw failure('invalid_media', `Cannot read audio from ${file}. Check the recording with ffprobe.`);
  });
  const { streams, format } = JSON.parse(stdout);
  const seconds = Number(streams?.[0]?.duration) || Number(format?.duration);
  if (!streams?.length || !Number.isFinite(seconds) || seconds <= 0) {
    throw failure('invalid_media', `Cannot determine audio duration: ${file}`);
  }
  return Math.round(seconds * 1000);
}

async function encode(file, start, length, signal) {
  const directory = await mkdtemp(path.join(tmpdir(), 'transcribe-audio-'));
  const audioPath = path.join(directory, 'audio.mp3');
  try {
    await run('ffmpeg', [
      '-nostdin', '-loglevel', 'error', '-ss', String(start / 1000), '-i', path.resolve(file),
      ...(length ? ['-t', String(length / 1000)] : []),
      '-map', '0:a:0', '-ac', '1', '-ar', '16000', '-b:a', '48k', audioPath,
    ], { signal });
    if ((await stat(audioPath)).size > maxBytes) throw new Error('Encoded audio too large. Check duration with ffprobe.');
    return { audio: await readFile(audioPath, { encoding: 'base64', signal }), mediaType: 'audio/mpeg' };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

export function planParts(duration, checkpoint) {
  const parts = [];
  function add(start, length, depth = 0) {
    const saved = checkpoint?.parts[`${start}:${length}`];
    if (saved === 'split') {
      if (length < 2000 || depth >= 8) throw new Error('Invalid split checkpoint.');
      const half = Math.floor(length / 2);
      add(start, half, depth + 1);
      add(start + half, length - half, depth + 1);
    } else {
      if (saved && typeof saved.text !== 'string') throw new Error('Invalid checkpoint response.');
      parts.push({ start, length, depth, saved });
    }
  }
  if (duration > hour) {
    for (let start = 0; start < duration; start += hour) add(start, Math.min(hour, duration - start));
  } else {
    add(0, duration);
  }
  return parts;
}

export async function submitAudio(file, submit, { duration, parts, checkpoint }, { progress, signal }) {
  const type = types[path.extname(file).toLowerCase()];
  const large = (await stat(file)).size > maxBytes;
  const chunks = [];

  const resumed = new Set();
  async function part({ start, length, depth, saved }, label) {
    signal?.throwIfAborted();
    const id = `${start}:${length}`;
    if (saved) {
      progress?.(`Reusing completed part ${label}`);
      chunks.push({ offsetMilliseconds: start, response: saved });
      resumed.add(start);
      return;
    }
    progress?.(`Preparing part ${label}`);
    const media = type && !large && !depth && duration <= hour
      ? { audio: await readFile(file, { encoding: 'base64', signal }), mediaType: type }
      : await encode(file, start, length, signal);
    try {
      progress?.(`Uploading part ${label}`);
      const response = await submit(media);
      if (duration > hour || depth) checkpoint?.save(id, response);
      chunks.push({ offsetMilliseconds: start, response });
    } catch (error) {
      if (error.status !== 413 || !length || length < 2000 || depth >= 8) throw error;
      checkpoint?.save(id, 'split');
      progress?.(`Splitting rejected part ${label}`);
      const half = Math.floor(length / 2);
      await part({ start, length: half, depth: depth + 1 }, `${label} (first half)`);
      await part({ start: start + half, length: length - half, depth: depth + 1 }, `${label} (second half)`);
    }
  }
  try {
    for (const [index, item] of parts.entries()) await part(item, `${index + 1}/${parts.length}`);
  } catch (error) {
    const cause = signal?.reason ?? error;
    if (checkpoint && chunks.length) {
      cause.completedParts = chunks.length;
      cause.message += ` ${chunks.length} completed parts saved. Keep the checkpoint to resume.`;
    }
    throw cause;
  }
  return { duration, resumed, result: chunks.length === 1 ? chunks[0].response : { chunks } };
}
