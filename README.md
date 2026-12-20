# Transcription CLI

A command-line tool for batch transcribing recordings with Microsoft MAI-Transcribe-2.5 (`microsoft/mai-transcribe-2.5`) through Vercel AI Gateway. This is the only transcription route.

## Upgrade to 2.0

- Successful runs print one absolute file path per line to stdout. Progress, warnings, and receipts go to stderr. A preview prints its plan to stdout.
- With `--json`, read one document. Success and partial results go to stdout. A complete failure goes to stderr. Check the exit code even when stdout contains a report.
- Exit 0 means success, 1 means an operational failure or partial batch, and 2 means missing input or invalid syntax. Unknown options now fail before file matching. Use `--` before filenames beginning with a dash.
- During 2.x, set `TRANSCRIBE_COMPAT=1` to keep the previous report streams, human table on stdout and exit 1 for usage errors while migrating scripts. Safety checks still apply.

## Quick reference

Run `transcribe --help` for the full option list. Use Node.js, Bun, FFmpeg and ffprobe. Run `bun run ci` to test with synthetic audio and mock responses.

| Task | Command |
| --- | --- |
| Check local setup offline | `transcribe doctor --json` |
| Verify the key online | `transcribe auth status --json` |
| Estimate cost without uploading | `transcribe --dry-run --json "calls/*.mp3"` |
| Transcribe with speaker labels | `transcribe --speakers --keyterm "Atlas Sync" call.mp3` |
| Save only text | `transcribe --no-raw-json call.mp3` |
| Render saved JSON offline | `transcribe --format txt,md,srt,vtt call.transcript.raw.json` |
| Replace a transcript locally | `transcribe --force call.transcript.raw.json` |
| Pay for a fresh transcription | `transcribe --force call.mp3` |

### Discover the interface

Run `transcribe --help --json` without credentials to inspect option aliases, values, defaults, repeatability, result and error fields, and exit codes. Use `--format=srt,vtt` or `--format srt,vtt`. Separate repeated keyterms with individual `--keyterm` options.

### Interrupt a batch

Press Ctrl+C once to stop local work and retain completed outputs. The CLI exits 130 for Ctrl+C, 143 for SIGTERM, or 129 for SIGHUP. If a request was in flight, check Gateway activity before submitting it again. A second signal stops immediately. Check `problem.data.completedParts` and run a preview with the same settings to inspect recovery.

## Installation

1. Clone the repository:
   ```bash
   git clone https://github.com/gunpowderlabs/transcribe.git
   cd transcribe
   ```

2. Install dependencies:
   ```bash
   bun install --frozen-lockfile
   ```

3. Set `AI_GATEWAY_API_KEY` in your environment or agent secret manager for uploads. The process environment takes priority, followed by `.env` beside the CLI and then `~/.env.local`. Keep secrets out of chat, command arguments and version control.

4. Optionally, install globally:
   ```bash
   bun link
   ```

### Check your installation

Run `transcribe doctor` after installation or when changing machines. It checks Node.js, FFmpeg, ffprobe, the configured provider, Gateway key presence and log access locally. It makes no network requests and writes no files. Bun is only needed for installation and tests. A missing key prevents uploads but you can still preview and render saved responses. A log warning alone is nonfatal.

Use `--json` for named checks with a status and remediation message. Success goes to stdout (exit 0) and a failed check to stderr (exit 1). Use `transcribe -- doctor` or `transcribe -- auth` for files named after commands.

### Verify credentials

Run `transcribe auth status` after setting or rotating a key. It makes one authenticated [GET /v1/credits](https://vercel.com/docs/ai-gateway/sdks-and-apis/rest-api#check-credit-balance) request with a 10-second timeout. It sends no audio, invokes no model and writes no logs. Output omits the key and account balances. Success confirms Gateway authentication only. Budgets and model access can still affect uploads.

With `--json`, check for exit 0 and `authenticated: true` on stdout. On failure, read `reason` and `message` from stderr. For `missing_credentials` or `authentication_failed`, check the secret and its permissions. Network failures and rate limits do not establish whether a key is valid.

## Audio and vocabulary

The CLI accepts individual paths and quoted globs. It sends MP3, WAV, FLAC and Opus directly when they fit. FFmpeg extracts the first audio track for other formats. Repeat `--keyterm "word or phrase"` for each spelling hint. Use `--speakers` to label speaker turns.

## Output

The CLI checks for output collisions before uploading. Rename ambiguous recordings or choose separate directories. Empty transcripts need review. Each file appears after its write completes.

- By default, each new transcription writes `<basename>.txt` and the full Gateway response with word timestamps in `<basename>.transcript.raw.json` beside the input.
- `--no-raw-json` requests segment timing and skips the JSON write. Existing JSON files are left alone. `--raw-json` still works. If both flags appear, the last one wins.
- The CLI preserves existing exports. It checks for text, requested speaker labels, and timed caption cues before skipping. If a check fails, inspect the file and export to a separate directory.
- Log files are stored in the `logs/` directory with timestamps. Set `TRANSCRIBE_LOG_DIR` to override the directory (relative paths resolve from the working directory); missing directories are created automatically.
- Diagnostic failures produce warnings. Completed outputs and their costs remain in the report.

## Pricing

The Gateway path reports the cost returned by Vercel when available. The listed rate for MAI-Transcribe-2.5 is $0.10 per hour of audio.

## Environment Variables

- `AI_GATEWAY_API_KEY`: Your Vercel AI Gateway API key
- `TRANSCRIBE_PROVIDER`: Optional provider setting. The only supported value is `gateway`. The `--provider gateway` flag takes precedence.
- `DEBUG_LOGS`: Set to 'true' to enable detailed metadata logging (optional)

## Recover a transcript offline

If text is missing and the matching raw response exists, the CLI renders it locally. You can also pass `transcribe --speakers call.transcript.raw.json` without the recording or a key. Invalid responses fail without an upload. Keep recordings and their responses together with unique basenames.

## Retry policy

The CLI retries connection setup failures up to twice. After a timeout, a server error, or an unreadable response, check Gateway activity before retrying. The request may have incurred a charge. For HTTP 429, wait for the reported retry interval when available.

## Large recordings

Install FFmpeg and ffprobe for duration checks and automatic splitting. The CLI uses a local 64 MiB threshold to avoid buffering large inputs. It converts larger files to mono MP3 and splits audio longer than one hour. On HTTP 413 it halves the rejected part, up to eight levels. It leaves the original intact.

For multiple requests, the raw file contains `chunks` with each part's `offsetMilliseconds` and unmodified `response`. Rendered timings refer to the original recording. Speaker 2.1 means speaker 1 in part 2. Check identities across boundaries. A failed batch of parts can still incur charges for completed parts.

## Choose an output directory

Use `transcribe --output-dir transcripts "calls/*.mp3"` to keep outputs together. New transcriptions write a private `.<basename>.source` file with hashes of the input path and content. Keep it with your outputs to detect replaced recordings. Legacy recordings without markers still use filename matching. When the destination has no raw response, the CLI also checks beside the recording for reusable JSON. Pass the JSON directly if the recording is unavailable.

## Replace existing outputs

`transcribe --force call.mp3` sends a fresh, billable request. `transcribe --force call.transcript.raw.json` rerenders locally. Each replaces selected outputs after a successful response. Move previous JSON aside before forcing a text-only run. Collision checks always apply.

## Preview a batch

`transcribe --dry-run "calls/*.mp3"` lists the planned uploads, local renders, skips, paths and estimated cost. Each preview row lists planned file actions in `changes`. Only uploads count toward the estimate. The preview and the real run check all recordings that need transcription with ffprobe before the first upload. A preview needs no Gateway credentials. It writes no logs or output files.

## Export text and captions

Select one or more formats with `--format txt,md,srt,vtt`. Without the option the CLI saves TXT. Each output uses the recording basename. For offline exports, run `transcribe --format md,srt,vtt --speakers call.transcript.raw.json`. Captions use timed phrases, one cue per phrase. Missing or invalid times stop subtitle generation. Existing files stay intact unless you use `--force`.

## Read results in scripts

`transcribe --json --dry-run "calls/*.mp3"` prints one JSON document. Check `ok` and the exit status. Each entry in `results` includes `input`, `action`, `files`, `duration` in seconds, `cost` in USD, and `warnings`. Actions are `transcribe`, `render`, `skip` or `failed`. Each failed row has a string `error` and a structured `problem`. Use `reason`, `retryable`, optional `requestId`, `retryAfter` in seconds and `next[].argv` for recovery. A complete failure includes these fields at the top level and `totalCost` for successful batches. Failed batches report a null total because some requests may have been billed.

## License

MIT

## Contributing

Contributions are welcome! Please feel free to submit a Pull Request.

## Resume interrupted recordings

For a normal split run with raw JSON enabled, the CLI saves completed parts in a private `.transcribe-*.partial.json` file. Retry with the same recording, destination, vocabulary and speaker settings to reuse those parts. The CLI removes the checkpoint when it saves the complete raw file. The preview validates local exports and estimates only the remaining audio. Check `resumedParts` and `uploadSeconds` in the JSON report. Actual results charge only newly submitted parts. `--force` and `--no-raw-json` bypass checkpoints.
