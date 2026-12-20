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

function cueTime(value, separator) {
  const match = /^(?:(\d+):)?([0-5]\d):([0-5]\d)([,.])(\d{3})$/.exec(value);
  if (!match || match[4] !== separator) return NaN;
  return ((Number(match[1] ?? 0) * 60 + Number(match[2])) * 60 + Number(match[3])) * 1000 + Number(match[5]);
}

export function checkExportLabels(file, format, content, speakers) {
  if (!content) throw failure('empty_transcript', `Empty transcript: ${file}. Review before retrying.`);
  const known = /^(?:\*\*)?Speaker \d+(?:\.\d+)?:/m;
  if (format === 'txt' || format === 'md') return !speakers || known.test(content);

  const blocks = content.split(/\r?\n\s*\r?\n/);
  const cues = format === 'srt' ? blocks : blocks.filter((block, index) =>
    !(index === 0 && /^WEBVTT(?:\s|$)/.test(block)) && !/^(?:NOTE|STYLE|REGION)(?:\s|$)/.test(block));
  const separator = format === 'srt' ? ',' : '.';
  let previous = -1;
  let allLabeled = true;
  for (const block of cues) {
    const lines = block.split(/\r?\n/);
    const index = lines.findIndex(line => line.includes('-->'));
    if (index < 0 || index > 1) throw failure('invalid_captions', `Invalid timed cues in ${file}.`);
    const [from, arrow, to] = lines[index].trim().split(/\s+/);
    const start = cueTime(from, separator);
    const end = cueTime(to, separator);
    const body = lines.slice(index + 1).join('\n').trim();
    if (arrow !== '-->' || !Number.isSafeInteger(start) || !Number.isSafeInteger(end)
        || start < previous || end <= start || !body) {
      throw failure('invalid_captions', `Invalid timed cues in ${file}. Preserve it and export to another directory.`);
    }
    previous = start;
    if (!known.test(body) && !body.startsWith('Speaker unknown:')) allLabeled = false;
  }
  if (!cues.length) throw failure('invalid_captions', `Missing timed cues in ${file}.`);
  return !speakers || (allLabeled && known.test(content));
}
