import { setTimeout as delay } from 'node:timers/promises';
import { submitAudio } from './media.js';

export const GATEWAY_MODEL = 'microsoft/mai-transcribe-2.5';
const GATEWAY_URL = 'https://ai-gateway.vercel.sh/v4/ai/transcription-model';
export const PRICE_PER_MINUTE = 0.10 / 60;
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
export async function transcribeWithGateway(filePath, { speakers, rawJson, keyterms }, apiKey, checkpoint) {
  const { result, duration, resumed } = await submitAudio(filePath, audio =>
    requestTranscript(audio, { speakers, rawJson, keyterms }, apiKey), checkpoint);
  const transcript = readTranscript(result, { speakers, rawJson });
  if (resumed.size) {
    transcript.warnings.push(`Reused ${resumed.size} completed parts from a previous attempt.`);
    transcript.costInfo.estimatedCost = result.chunks.reduce((sum, part) =>
      resumed.has(part.offsetMilliseconds) ? sum : sum + costOf(part.response), 0);
  }
  if (duration && Math.abs(duration - transcript.duration * 1000) > Math.max(2000, duration * 0.05)) {
    transcript.warnings.push(`Check coverage: audio ${duration / 1000}s, Gateway ${transcript.duration}s.`);
  }
  return transcript;
}

async function requestTranscript(audio, { speakers, rawJson, keyterms }, apiKey) {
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
  });

  if (!response.ok) {
    const body = await response.json().catch(() => null);
    const message = body?.error?.message ?? response.statusText;
    throw Object.assign(new Error(`AI Gateway transcription failed (HTTP ${response.status}): ${message}`), { status: response.status });
  }

  return response.json();
}

function costOf(response) {
  return Number(response.providerMetadata?.gateway?.cost ??
    (response.durationInSeconds ?? 0) / 60 * PRICE_PER_MINUTE);
}

export function readTranscript(result, { speakers, rawJson }) {
  if (Array.isArray(result?.chunks)) {
    const parts = result.chunks.map(({ response, offsetMilliseconds }, index) => {
      if (!Number.isFinite(offsetMilliseconds) || offsetMilliseconds < 0 || typeof response?.text !== 'string') {
        throw new Error('Invalid transcript chunk.');
      }
      if (!response.text.trim()) return { ...response, phrases: [] };
      const phrases = (response.providerMetadata?.azure?.phrases ?? []).map(phrase => ({
        ...phrase,
        speaker: phrase.speaker == null ? null : `${index + 1}.${phrase.speaker}`,
        offsetMilliseconds: offsetMilliseconds + phrase.offsetMilliseconds,
        words: phrase.words?.map(word => ({
          ...word, offsetMilliseconds: offsetMilliseconds + word.offsetMilliseconds,
        })),
      }));
      if (speakers && !phrases.some(p => p.text?.trim() && p.speaker != null)) {
        throw new Error(`Missing speaker labels in part ${index + 1}.`);
      }
      return { ...response, phrases };
    });
    const routing = parts.map(p => p.providerMetadata?.gateway?.routing?.canonicalSlug);
    if (routing.some(model => model && model !== GATEWAY_MODEL)) throw new Error('Unexpected chunk model.');
    const merged = readTranscript({
      text: parts.map(p => p.text).filter(Boolean).join('\n\n'),
      durationInSeconds: parts.reduce((sum, p) => sum + (p.durationInSeconds ?? 0), 0),
      warnings: parts.flatMap(p => p.warnings ?? []),
      providerMetadata: { azure: { phrases: parts.flatMap(p => p.phrases) } },
    }, { speakers, rawJson });
    merged.rawResponse = result;
    merged.costInfo.estimatedCost = parts.reduce((sum, p) => sum + costOf(p), 0);
    if (speakers) merged.warnings.push('Speaker IDs are local to each part (part.speaker).');
    return merged;
  }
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
    phrases: speech,
    warnings,
    duration,
    costInfo: {
      model,
      pricePerMinute: PRICE_PER_MINUTE,
      estimatedCost: costOf(result),
    },
    rawResponse: result,
    debugMetadata: {
      generationId: gateway?.generationId,
      provider: gateway?.routing?.finalProvider,
      warnings: result.warnings,
    },
  };
}
