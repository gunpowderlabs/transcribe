import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const types = { '.flac': 'audio/flac', '.mp3': 'audio/mpeg', '.opus': 'audio/ogg', '.wav': 'audio/wav' };
const maxBytes = 64 * 1024 * 1024;
const hour = 3_600_000;

export async function durationMs(file) {
  const { stdout } = await run('ffprobe', [
    '-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=duration:format=duration',
    '-of', 'json', path.resolve(file),
  ]);
  const { streams, format } = JSON.parse(stdout);
  const seconds = Number(streams?.[0]?.duration) || Number(format?.duration);
  if (!streams?.length || !Number.isFinite(seconds) || seconds <= 0) {
    throw new Error(`Cannot determine audio duration: ${file}`);
  }
  return Math.round(seconds * 1000);
}

async function encode(file, start, length) {
  const directory = await mkdtemp(path.join(tmpdir(), 'transcribe-audio-'));
  const audioPath = path.join(directory, 'audio.mp3');
  try {
    await run('ffmpeg', [
      '-nostdin', '-loglevel', 'error', '-ss', String(start / 1000), '-i', path.resolve(file),
      ...(length ? ['-t', String(length / 1000)] : []),
      '-map', '0:a:0', '-ac', '1', '-ar', '16000', '-b:a', '48k', audioPath,
    ]);
    if ((await stat(audioPath)).size > maxBytes) throw new Error('Encoded audio too large. Check duration with ffprobe.');
    return { audio: await readFile(audioPath, 'base64'), mediaType: 'audio/mpeg' };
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

export async function submitAudio(file, submit, checkpoint) {
  const type = types[path.extname(file).toLowerCase()];
  const large = (await stat(file)).size > maxBytes;
  const duration = await durationMs(file).catch(error => {
    if (large) throw error;
    return null;
  });
  const chunks = [];

  const resumed = new Set();
  async function part({ start, length, depth, saved }) {
    const id = `${start}:${length}`;
    if (saved) {
      chunks.push({ offsetMilliseconds: start, response: saved });
      resumed.add(start);
      return;
    }
    const media = type && !large && !depth && duration <= hour
      ? { audio: await readFile(file, 'base64'), mediaType: type }
      : await encode(file, start, length);
    try {
      const response = await submit(media);
      if (duration > hour || depth) checkpoint?.save(id, response);
      chunks.push({ offsetMilliseconds: start, response });
    } catch (error) {
      if (error.status !== 413 || !length || length < 2000 || depth >= 8) throw error;
      checkpoint?.save(id, 'split');
      const half = Math.floor(length / 2);
      await part({ start, length: half, depth: depth + 1 });
      await part({ start: start + half, length: length - half, depth: depth + 1 });
    }
  }
  for (const item of planParts(duration, checkpoint)) await part(item);
  return { duration, resumed, result: chunks.length === 1 ? chunks[0].response : { chunks } };
}
