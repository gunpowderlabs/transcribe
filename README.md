# Transcribe

Turn audio and video into speaker-labeled text, Markdown, SRT or WebVTT. New transcriptions use Microsoft MAI-Transcribe-2.5 (`microsoft/mai-transcribe-2.5`) through Vercel AI Gateway. Previews and exports from saved responses run locally.

[Installation](#installation) · [Sign in](#sign-in) · [Grok Bot setup](#grok-bot-setup) · [Quick reference](#quick-reference) · [Upgrading from v1](#upgrade-to-20)

## Installation

Use Node.js 22 or newer, Git, Bun, and FFmpeg with ffprobe. Bun installs the dependencies and links the command. Node.js runs it.

```bash
git clone https://github.com/gunpowderlabs/transcribe.git
cd transcribe
bun install --frozen-lockfile
bun link
transcribe --version
```

Keep the checkout in place. If your shell cannot find `transcribe`, add Bun's binary directory (usually `~/.bun/bin`) to `PATH`. You can also run `node transcribe.js` from the checkout.

For an existing clone, check that `git remote -v` points to `gunpowderlabs/transcribe`. To update an older remote over HTTPS, run `git remote set-url origin https://github.com/gunpowderlabs/transcribe.git`. On a clean `master` branch, run `git pull --ff-only`, then repeat the install, link and version checks above.

### Sign in

For interactive setup in v2.2, run this in a terminal.

```bash
transcribe auth login
```

- **Create a key.** Install the [Vercel CLI](https://vercel.com/docs/cli) with `npm install -g vercel` if needed. Choose **Sign in with Vercel** and name the profile, for example `work`. Transcribe reuses your Vercel session or starts `vercel login`. Choose the team that should pay and a monthly limit of $5, $10, a custom whole-dollar amount, or no per-key limit. Review the team and budget before confirming creation of `transcribe-work`.
- **Use an existing key.** Choose a saved profile, import the configured key or paste a [Gateway key](https://vercel.com/docs/ai-gateway/authentication-and-byok) into the masked prompt. Vercel only shows the secret when you create it. You can reuse a key if you saved its value. These options work without the Vercel CLI.

Transcribe verifies the key before selecting the profile. The secret stays in the OS credential store (macOS Keychain, Windows Credential Manager or Linux Secret Service). Only profile names and local IDs go in `~/.config/transcribe`. Importing a key leaves the original in place.

For automation or a machine without an accessible credential store, set `AI_GATEWAY_API_KEY` through your secret manager. Skip interactive login. Keep keys out of chat, command arguments and version control.

### Choose which team pays

For one recording, use `transcribe --profile work --speakers call.mp3`. An explicit profile takes priority over every other source. If it is unavailable, the upload stops. Without `--profile`, Transcribe checks these sources in order.

1. `AI_GATEWAY_API_KEY` exported in the process environment
2. The selected profile
3. `.env` beside the CLI
4. `~/.env.local` as a deprecated fallback through v2

When the home file supplies the key, Transcribe warns you. Run `transcribe auth login` to import it or export the key through your secret manager. Set `TRANSCRIBE_HOME_ENV=0` to disable the fallback now. Transcribe ignores all other settings in that file.

| Command | Effect |
| --- | --- |
| `transcribe auth status` | Verify the key a normal upload would use. |
| `transcribe auth status --profile work` | Verify just this profile. For keys created here, show the account and team recorded at creation. |
| `transcribe auth switch` | Pick and verify a saved profile before making it the default. An exported environment key still takes precedence. |
| `transcribe auth logout --profile work` | Remove this local copy after confirmation. The remote key and Vercel CLI session remain valid. |
| `transcribe auth revoke --profile work` | Disable a key created by Transcribe for every client and remove the local profile. Requires the matching Vercel account, team access and typing the profile name. |

To disable a dedicated key, use `revoke` **before** logging out. After logout, manage the key in the Vercel dashboard. For a newly created key that failed verification, check `transcribe auth status --profile work` and switch to it once it works. If the outcome of a key change is unknown, check the team's Gateway keys in Vercel before trying again.

### Check your installation

Run these checks in the environment that will process recordings. Add `--profile work` to both commands to check a specific profile.

| Command | What it checks | Network |
| --- | --- | --- |
| `transcribe doctor` | Node.js, FFmpeg, ffprobe, provider, key presence and log access | Offline |
| `transcribe auth status` | Whether Vercel AI Gateway accepts the configured key | One read-only request |

Neither command sends audio, runs a model or writes logs. If `doctor` reports only a missing key, you can still preview recordings and export saved responses. A log warning alone is nonfatal.

```bash
transcribe doctor --json
transcribe auth status --json
```

With the default v2 settings, each check prints one JSON document to stdout on success (exit 0) or stderr on failure (exit 1). Inspect `keySource` if a key change seems to have no effect.

- **Local setup** — Review `checks[]` for `fail` or `warn` and follow each message. A present key still needs online verification.
- **Authentication** — Look for `"authenticated": true`. The CLI calls [GET /v1/credits](https://vercel.com/docs/ai-gateway/sdks-and-apis/rest-api#check-credit-balance) with a 10-second timeout and omits the key and balances from output. Budgets and model permissions can still limit uploads.
- **Failed authentication check** — Read `reason` and `message`. Check the secret and its permissions for `missing_credentials` or `authentication_failed`. Network errors and rate limits leave the key's validity unknown.

### First recording

Replace `call.mp3` with your recording. Preview the planned files and estimated cost first.

```bash
transcribe --dry-run --speakers call.mp3
```

When ready to upload, run `transcribe --speakers call.mp3`. A new transcription saves `call.txt` and `call.transcript.raw.json` beside the recording. Add `--no-raw-json` to save only the text.

## Grok Bot setup

For a cloud installation, use a dedicated Gateway key and [Grok Bot's secure secret card](https://docs.grok.com/grok-bot/vault). The CLI works on its own. If you have a private transcription skill, attach its `SKILL.md` separately so Grok Bot can [save it as a private skill](https://docs.grok.com/grok-bot/skills-routines-and-automations).

Copy this prompt into Grok Bot.

```text
Install https://github.com/gunpowderlabs/transcribe on your cloud computer.
Follow the README installation steps. Keep the checkout and make transcribe
available on PATH in future sessions. Use Microsoft through Vercel AI Gateway.

Skip interactive login. Run transcribe doctor --json. If needed, request AI_GATEWAY_API_KEY
through the secure secret card. Keep its value out of chat, commands and logs.
In a fresh shell, run these three checks and report the results.
- transcribe --version         (2.2 or newer)
- transcribe doctor --json     (no failed checks)
- transcribe auth status --json (authenticated: true)

If I attached a SKILL.md, save it as a private skill and verify it is enabled.
Report any blockers. Stop before uploading audio or starting a transcription.
```

## Quick reference

Run `transcribe --help` for all options. Use `transcribe -- doctor` or `transcribe -- auth` for files named after commands.

| Task | Command |
| --- | --- |
| Sign in or reuse a key | `transcribe auth login` |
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

## Upgrade to 2.0

- Successful runs print one absolute file path per line to stdout. Progress, warnings, and receipts go to stderr. A preview prints its plan to stdout.
- With `--json`, read one document. Success and partial results go to stdout. A complete failure goes to stderr. Check the exit code even when stdout contains a report.
- Exit 0 means success, 1 means an operational failure or partial batch, and 2 means missing input or invalid syntax. Unknown options now fail before file matching. Use `--` before filenames beginning with a dash.
- During 2.x, set `TRANSCRIBE_COMPAT=1` to keep the previous report streams, human table on stdout and exit 1 for usage errors while migrating scripts. Safety checks still apply.

## Audio and vocabulary

The CLI accepts individual paths and quoted globs. It sends MP3, WAV, FLAC and Opus directly when they fit. FFmpeg extracts the first audio track for other formats. Repeat `--keyterm "word or phrase"` for each spelling hint. Use `--speakers` to label speaker turns.

## Output

The CLI checks for output collisions before uploading. Rename ambiguous recordings or choose separate directories. Empty transcripts need review. Each file appears after its write completes.

- By default, each new transcription writes `<basename>.txt` and the full Gateway response with word timestamps in `<basename>.transcript.raw.json` beside the input.
- `--no-raw-json` requests segment timing and skips the JSON write. Existing JSON files are left alone. `--raw-json` still works. If both flags appear, the last one wins.
- The CLI preserves existing exports. It checks for text, requested speaker labels, and timed caption cues before skipping. If a check fails, inspect the file and export to a separate directory.
- Transcribe stores diagnostic logs in your user account. On macOS it uses `~/Library/Logs/transcribe`, on Windows `%LOCALAPPDATA%\transcribe\logs`, and on Linux `$XDG_STATE_HOME/transcribe/logs` or `~/.local/state/transcribe/logs`. Set `TRANSCRIBE_LOG_DIR` to override the directory. Relative paths start in the working directory.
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

## Resume interrupted recordings

For a normal split run with raw JSON enabled, the CLI saves completed parts in a private `.transcribe-*.partial.json` file. Retry with the same recording, destination, vocabulary and speaker settings to reuse those parts. The CLI removes the checkpoint when it saves the complete raw file. The preview validates local exports and estimates only the remaining audio. Check `resumedParts` and `uploadSeconds` in the JSON report. Actual results charge only newly submitted parts. `--force` and `--no-raw-json` bypass checkpoints.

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

[MIT](LICENSE)

## Contributing

Run `bun run ci` before submitting a pull request. The tests use synthetic audio and mock Gateway responses.
