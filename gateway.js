import { setTimeout as delay } from 'node:timers/promises';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const GATEWAY_MODEL = 'microsoft/mai-transcribe-2.5';
const GATEWAY_URL = 'https://ai-gateway.vercel.sh/v4/ai/transcription-model';
const PRICE_PER_MINUTE = 0.10 / 60;
const AUDIO_MEDIA_TYPES = {
  '.flac': 'audio/flac',
  '.mp3': 'audio/mpeg',
  '.opus': 'audio/ogg',
  '.wav': 'audio/wav',
};
const run = promisify(execFile);

async function readAudio(filePath) {
  const mediaType = AUDIO_MEDIA_TYPES[path.extname(filePath).toLowerCase()];
  if (mediaType) {
    return { audio: await readFile(filePath, 'base64'), mediaType };
  }

  const directory = await mkdtemp(path.join(tmpdir(), 'transcribe-audio-'));
  const audioPath = path.join(directory, 'audio.mp3');
  try {
    await run('ffmpeg', [
      '-nostdin', '-loglevel', 'error', '-i', path.resolve(filePath),
      '-map', '0:a:0', '-ac', '1', '-ar', '16000', '-b:a', '48k', audioPath,
    ]);
    return { audio: await readFile(audioPath, 'base64'), mediaType: 'audio/mpeg' };
  } catch (error) {
    if (error.code === 'ENOENT') {
      throw new Error('FFmpeg is required to convert this input to a supported audio format.');
    }
    throw error;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

/** Format Azure phrases using the speaker IDs in the Gateway response. */
function formatGatewayTranscript(result, speakers) {
  if (typeof result?.text !== 'string') {
    throw new Error('AI Gateway did not return transcript text.');
  }
  if (!result.text.trim()) throw new Error('No speech returned. Review the recording.');
  if (!speakers) return result.text;

  const phrases = result.providerMetadata?.azure?.phrases?.filter(phrase => phrase.text?.trim());
  if (!phrases?.some(phrase => phrase.speaker != null)) {
    throw new Error('AI Gateway returned text without the requested speaker labels.');
  }

  return phrases
    .map(phrase => `Speaker ${phrase.speaker ?? 'unknown'}: ${phrase.text}`)
    .join('\n\n');
}

async function send(request) {
  for (let attempt = 0; ; attempt++) {
    let response;
    let wait = 1000 * 2 ** attempt;
    try {
      response = await fetch(GATEWAY_URL, { ...request, signal: AbortSignal.timeout(600_000) });
    } catch (error) {
      const code = error.cause?.code ?? error.code;
      if (attempt >= 2 || !['EAI_AGAIN', 'ECONNREFUSED', 'UND_ERR_CONNECT_TIMEOUT'].includes(code)) throw error;
      await delay(wait);
      continue;
    }
    if (attempt >= 2 || ![429, 500, 502, 503, 504].includes(response.status)) return response;
    const retry = response.headers.get('retry-after');
    if (retry !== null) {
      const ms = /^\d+$/.test(retry) ? Number(retry) * 1000 : Date.parse(retry) - Date.now();
      if (ms > 30_000) return response;
      if (Number.isFinite(ms)) wait = Math.max(0, ms);
    }
    await response.body?.cancel();
    await delay(wait);
  }
}

/** Transcribe a recording through Vercel AI Gateway. */
export async function transcribeWithGateway(filePath, { speakers, rawJson, keyterms }, apiKey) {
  const audio = await readAudio(filePath);
  const response = await send({
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      'ai-gateway-protocol-version': '0.0.1',
      'ai-transcription-model-specification-version': '4',
      'ai-model-id': GATEWAY_MODEL,
    },
    body: JSON.stringify({
      ...audio,
      providerOptions: {
        azure: {
          timestamps: rawJson ? 'word' : 'segment',
          diarization: speakers ? { enabled: true } : undefined,
          phraseList: keyterms?.length ? { phrases: keyterms } : undefined,
        },
      },
    }),
    signal: AbortSignal.timeout(10 * 60 * 1000),
  });

  if (!response.ok) {
    const body = await response.json().catch(() => null);
    const message = body?.error?.message ?? response.statusText;
    throw Object.assign(new Error(`AI Gateway transcription failed (HTTP ${response.status}): ${message}`), { status: response.status });
  }

  return readTranscript(await response.json(), { speakers, rawJson });
}

export function readTranscript(result, { speakers, rawJson }) {
  const gateway = result?.providerMetadata?.gateway;
  const formattedText = formatGatewayTranscript(result, speakers);
  const warnings = (result.warnings ?? []).map(w => w.message ?? JSON.stringify(w));
  const phrases = result.providerMetadata?.azure?.phrases ?? [];
  const speech = phrases.filter(p => p.text?.trim());
  if (rawJson && (!speech.length || speech.some(p => !p.words?.length ||
      p.words.some(w => !Number.isFinite(w.offsetMilliseconds) || !Number.isFinite(w.durationMilliseconds))))) {
    warnings.push('Missing word timestamps. Review the raw response before using timing data.');
  }
  const duration = result.durationInSeconds ?? 0;
  const model = gateway?.routing?.canonicalSlug ?? GATEWAY_MODEL;
  if (model !== GATEWAY_MODEL) throw new Error(`Unexpected transcription model: ${model}`);
  return {
    formattedText,
    warnings,
    duration,
    costInfo: {
      model,
      pricePerMinute: PRICE_PER_MINUTE,
      estimatedCost: gateway?.cost == null ? duration / 60 * PRICE_PER_MINUTE : Number(gateway.cost),
    },
    rawResponse: result,
    debugMetadata: {
      generationId: gateway?.generationId,
      provider: gateway?.routing?.finalProvider,
      warnings: result.warnings,
    },
  };
}
