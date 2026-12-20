import { failure } from './errors.js';
import { setTimeout as delay } from 'node:timers/promises';
import { submitAudio } from './media.js';

export const GATEWAY_MODEL = 'microsoft/mai-transcribe-2.5';
const GATEWAY_ORIGIN = 'https://ai-gateway.vercel.sh';
const GATEWAY_URL = GATEWAY_ORIGIN + '/v4/ai/transcription-model';
export const PRICE_PER_MINUTE = 0.10 / 60;

export async function verifyGatewayKey(apiKey, signal) {
  if (!apiKey?.trim()) {
    throw failure('missing_credentials', 'Run transcribe auth login or set AI_GATEWAY_API_KEY in your environment or secret manager.');
  }
  const timeout = AbortSignal.timeout(10_000);
  const response = await fetch(GATEWAY_ORIGIN + '/v1/credits', {
    method: 'GET', redirect: 'error', signal: AbortSignal.any([signal, timeout]),
    headers: { Authorization: `Bearer ${apiKey}` },
  }).catch(() => {
    signal.throwIfAborted();
    if (timeout.aborted) throw failure('timeout', 'Gateway authentication check timed out. Try again.', { retryable: true });
    throw failure('network_error', 'Could not reach AI Gateway. Check network access and retry.', { retryable: true });
  });

  // Never print account balances, response text or transport errors.
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    const { status } = response;
    if (status === 401 || status === 403) {
      throw failure('authentication_failed', `Gateway denied access (HTTP ${status}). Check the selected Gateway key and its permissions.`, { status });
    }
    const limited = status === 429;
    const retryable = limited || status >= 500 || status === 408;
    throw failure(limited ? 'rate_limited' : 'gateway_rejected',
      `Gateway authentication check failed (HTTP ${status}).${retryable ? ' Try again later.' : ''}`, { status, retryable });
  }
  const body = await response.json().catch(() => null);
  signal.throwIfAborted();
  if (timeout.aborted) throw failure('timeout', 'Gateway authentication check timed out. Try again.', { retryable: true });
  if (!['string', 'number'].includes(typeof body?.balance) ||
      !String(body.balance).trim() || !Number.isFinite(Number(body.balance))) {
    throw failure('invalid_response', 'Unexpected Gateway response. Could not verify authentication.');
  }
}

/** Format Azure phrases using the speaker IDs in the Gateway response. */
function formatGatewayTranscript(result, speakers) {
  if (typeof result?.text !== 'string') {
    throw failure('invalid_response', 'AI Gateway did not return transcript text.');
  }
  if (!result.text.trim()) throw failure('no_speech', 'No speech returned. Review the recording.');
  if (!speakers) return result.text;

  const phrases = result.providerMetadata?.azure?.phrases?.filter(phrase => phrase.text?.trim());
  if (!phrases?.some(phrase => phrase.speaker != null)) {
    throw failure('missing_speaker_labels', 'AI Gateway returned text without the requested speaker labels.');
  }

  return phrases
    .map(phrase => `Speaker ${phrase.speaker ?? 'unknown'}: ${phrase.text}`)
    .join('\n\n');
}

function unknownOutcome() {
  return Object.assign(new Error('Gateway completion is unknown. Check Gateway activity before repeating a paid request.'), {
    reason: 'unknown_outcome', retryable: false,
  });
}

function interrupted(signal) {
  const error = signal.reason;
  error.remote = 'unknown';
  error.message += ' Gateway completion is unknown. Check activity before retrying.';
  return error;
}

async function send(request, progress, signal) {
  for (let attempt = 0; ; attempt++) {
    signal?.throwIfAborted();
    try {
      const timeout = AbortSignal.timeout(600_000);
      const pending = fetch(GATEWAY_URL, { ...request, redirect: 'error', signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
      progress?.('Transcribing via Microsoft MAI-Transcribe-2.5');
      return await pending;
    } catch (error) {
      if (signal?.aborted) throw interrupted(signal);
      const code = error.cause?.code ?? error.code;
      if (!['EAI_AGAIN', 'ECONNREFUSED', 'UND_ERR_CONNECT_TIMEOUT'].includes(code)) throw unknownOutcome();
      if (attempt >= 2) throw Object.assign(new Error('Cannot connect to AI Gateway.'), {
        reason: 'connection_failed', retryable: true,
      });
      progress?.(`Retrying connection (${attempt + 1}/2)`);
      await delay(1000 * 2 ** attempt, undefined, { signal });
    }
  }
}

/** Transcribe a recording through Vercel AI Gateway. */
export async function transcribeWithGateway(filePath, options, apiKey, plan) {
  const { speakers, rawJson } = options;
  const { result, duration, resumed } = await submitAudio(filePath, audio =>
    requestTranscript(audio, options, apiKey), plan, options);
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

async function requestTranscript(audio, { speakers, rawJson, keyterms, progress, signal }, apiKey) {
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
  }, progress, signal);

  const { status, headers } = response;
  const requestId = headers.get('x-vercel-id') ?? headers.get('x-request-id') ?? undefined;
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    const failure = status >= 500 || status === 408 ? unknownOutcome()
      : new Error(`Gateway rejected the transcription (HTTP ${status}).`);
    if (status === 429) {
      failure.reason = 'rate_limited';
      failure.retryable = true;
      const retry = headers.get('retry-after');
      const seconds = /^\d+$/.test(retry) ? Number(retry) : (Date.parse(retry) - Date.now()) / 1000;
      if (Number.isFinite(seconds)) failure.retryAfter = Math.max(0, Math.ceil(seconds));
    }
    throw Object.assign(failure, { status, requestId });
  }
  return response.json().catch(() => {
    throw Object.assign(signal?.aborted ? interrupted(signal) : unknownOutcome(), { requestId });
  });
}

function costOf(response) {
  return Number(response.providerMetadata?.gateway?.cost ??
    (response.durationInSeconds ?? 0) / 60 * PRICE_PER_MINUTE);
}

export function readTranscript(result, { speakers, rawJson }) {
  if (Array.isArray(result?.chunks)) {
    const parts = result.chunks.map(({ response, offsetMilliseconds }, index) => {
      if (!Number.isFinite(offsetMilliseconds) || offsetMilliseconds < 0 || typeof response?.text !== 'string') {
        throw failure('invalid_response', 'Invalid transcript chunk.');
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
        throw failure('missing_speaker_labels', `Missing speaker labels in part ${index + 1}.`);
      }
      return { ...response, phrases };
    });
    const routing = parts.map(p => p.providerMetadata?.gateway?.routing?.canonicalSlug);
    if (routing.some(model => model && model !== GATEWAY_MODEL)) throw failure('unexpected_model', 'Unexpected chunk model.');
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
  if (model !== GATEWAY_MODEL) throw failure('unexpected_model', `Unexpected transcription model: ${model}`);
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
