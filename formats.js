import { failure } from './errors.js';
function timestamp(ms, separator) {
  const pad = value => String(value).padStart(2, '0');
  const total = Math.floor(ms / 1000);
  return [Math.floor(total / 3600), Math.floor(total / 60) % 60, total % 60].map(pad).join(':')
    + separator + String(ms % 1000).padStart(3, '0');
}

export function render(format, { formattedText, phrases }, speakers) {
  if (format === 'txt') return formattedText;
  if (format === 'md') {
    const body = speakers ? formattedText.replace(/^(Speaker [^:\n]+:)/gm, '**$1**') : formattedText;
    return `# Transcript\n\n${body}\n`;
  }

  if (!phrases.length) throw failure('missing_timing', 'Subtitles require timed speech.');
  const vtt = format === 'vtt';
  const separator = vtt ? '.' : ',';
  let previous = -1;
  const cues = phrases.map((phrase, index) => {
    const start = phrase.offsetMilliseconds;
    const end = start + phrase.durationMilliseconds;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start < previous || end <= start) {
      throw failure('invalid_timing', `Invalid timing in subtitle cue ${index + 1}.`);
    }
    previous = start;
    const range = `${timestamp(start, separator)} --> ${timestamp(end, separator)}`;
    const prefix = speakers ? `Speaker ${phrase.speaker ?? 'unknown'}: ` : '';
    const text = phrase.text.trim().replace(/\s+/g, ' ').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
    return (vtt ? '' : `${index + 1}\n`) + `${range}\n${prefix}${text}\n\n`;
  });
  return (vtt ? 'WEBVTT\n\n' : '') + cues.join('');
}
