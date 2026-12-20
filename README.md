# Transcription CLI

A command-line tool for batch transcribing recordings with Microsoft MAI-Transcribe-2.5 (`microsoft/mai-transcribe-2.5`) through Vercel AI Gateway. This is the only transcription route.

## Features

- Transcribe individual files or batches using glob patterns
- Smart formatting with paragraph segmentation
- Speaker diarization via the `--speakers` flag
- Progress tracking and detailed logs
- Cost reporting based on AI Gateway pricing
- Summary statistics and file breakdown after processing
- Skip previously transcribed files automatically

## Installation

1. Clone the repository:
   ```bash
   git clone https://github.com/gunpowderlabs/deepgram-transcribe.git
   cd deepgram-transcribe
   ```

2. Install dependencies:
   ```bash
   bun install
   ```

3. Add your Gateway key to a `.env` file or `~/.env.local`:
   ```
   AI_GATEWAY_API_KEY=your_api_key_here
   ```

4. Optionally, install globally:
   ```bash
   bun link
   ```

## Usage

### Basic Usage

Transcribe a single file:
```bash
bun transcribe.js path/to/audio.mp3
```

Transcribe with speaker labels:
```bash
transcribe --speakers "recordings/*.mp3"
```

The Gateway path sends MP3, WAV, FLAC, and Opus files directly. It uses FFmpeg to extract or convert audio from other media formats, including MP4 and M4A. With `--speakers` it writes speaker turns from Microsoft's returned speaker IDs. Repeat `--keyterm "word or phrase"` for each vocabulary hint.

To save only the text transcript, opt out of the default raw JSON file.
```bash
transcribe --no-raw-json recording.mp3
```

Transcribe using glob patterns:
```bash
bun transcribe.js "recordings/*.mp3"
```

Transcribe multiple patterns:
```bash
bun transcribe.js "folder1/*.mp3" "folder2/*.wav"
```

### Speaker Diarization

Enable speaker diarization to identify different speakers in the audio:
```bash
bun transcribe.js --speakers "recordings/meeting.mp3"
```

### If Installed Globally

```bash
transcribe "*.mp3"
```

## Output

- By default, each new transcription writes `<basename>.txt` and the full Gateway response with word timestamps in `<basename>.transcript.raw.json` beside the input.
- `--no-raw-json` requests segment timing and skips the JSON write. Existing JSON files are left alone. `--raw-json` still works. If both flags appear, the last one wins.
- The CLI skips a recording when all selected outputs exist and contain text.
- Log files are stored in the `logs/` directory with timestamps. Set `TRANSCRIBE_LOG_DIR` to override the directory (relative paths resolve from the working directory); missing directories are created automatically.
- Console output provides real-time status and summary statistics

## Pricing

The Gateway path reports the cost returned by Vercel when available. The listed rate for MAI-Transcribe-2.5 is $0.10 per hour of audio.

## Environment Variables

- `AI_GATEWAY_API_KEY`: Your Vercel AI Gateway API key
- `TRANSCRIBE_PROVIDER`: Optional provider setting. The only supported value is `gateway`. The `--provider gateway` flag takes precedence.
- `DEBUG_LOGS`: Set to 'true' to enable detailed metadata logging (optional)

## License

MIT

## Contributing

Contributions are welcome! Please feel free to submit a Pull Request.

The CLI checks every input and output path before uploading. If recordings share a destination, rename one of them. Empty transcripts need review. Each file is published only after the write finishes. Each run logs one JSON record per input.

## Recover a transcript offline

If text is missing and the matching raw response exists, the CLI renders it locally. You can also pass `transcribe --speakers call.transcript.raw.json` without the recording or a key. Invalid responses fail without an upload. Keep recordings and their responses together with unique basenames.

## Retry policy

The CLI retries connection setup failures, HTTP 429, and HTTP 500, 502, 503, and 504 up to twice. It honors `Retry-After` up to 30 seconds and returns the error for longer waits. An interrupted response or client timeout can follow a billable request, so the CLI stops on those errors.

## Large recordings

Install FFmpeg and ffprobe for duration checks and automatic splitting. The CLI uses a local 64 MiB threshold to avoid buffering large inputs. It converts larger files to mono MP3 and splits audio longer than one hour. On HTTP 413 it halves the rejected part, up to eight levels. It leaves the original intact.

For multiple requests, the raw file contains `chunks` with each part's `offsetMilliseconds` and unmodified `response`. Rendered timings refer to the original recording. Speaker 2.1 means speaker 1 in part 2. Check identities across boundaries. A failed batch of parts can still incur charges for completed parts.

## Choose an output directory

Use `transcribe --output-dir transcripts "calls/*.mp3"` to keep outputs together. The directory also holds a private `.<basename>.source` file with a hash of the source path to guard against different inputs sharing a destination. When the destination has no raw response, the CLI also checks beside the recording for reusable JSON. Pass the JSON directly if the recording is unavailable.

## Replace existing outputs

`transcribe --force call.mp3` sends a fresh, billable request. `transcribe --force call.transcript.raw.json` rerenders locally. Each replaces selected outputs after a successful response. Move previous JSON aside before forcing a text-only run. Collision checks always apply.

## Preview a batch

`transcribe --dry-run "calls/*.mp3"` lists the planned uploads, local renders, skips, paths and estimated cost. Only uploads count toward the estimate. The preview uses ffprobe and needs no Gateway credentials. It writes no logs or output files.

## Export text and captions

Select one or more formats with `--format txt,md,srt,vtt`. Without the option the CLI saves TXT. Each output uses the recording basename. For offline exports, run `transcribe --format md,srt,vtt --speakers call.transcript.raw.json`. Captions use timed phrases, one cue per phrase. Missing or invalid times stop subtitle generation. Existing files stay intact unless you use `--force`.

## Read results in scripts

`transcribe --json --dry-run "calls/*.mp3"` prints one JSON document. Check `ok` and the exit status. Each entry in `results` includes `input`, `action`, `files`, `duration` in seconds, `cost` in USD, and `warnings`. Actions are `transcribe`, `render`, `skip` or `failed`. The report includes `error` on failure and `totalCost` for successful batches. Failed batches report a null total because some requests may have been billed.
