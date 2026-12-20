# Transcribe

Turn audio or video into speaker-labeled text, Markdown, SRT, or WebVTT. New transcriptions send audio to Microsoft MAI-Transcribe-2.5 (`microsoft/mai-transcribe-2.5`) through Vercel AI Gateway. Previews and exports from saved responses work offline.

[Install](#installation) · [Quick reference](#quick-reference) · [Sign in](#sign-in) · [Agent skill](#agent-skill) · [Grok Bot](#grok-bot-setup) · [Upgrade](#upgrading)

## Installation

Install [Node.js](https://nodejs.org/) 22 or newer and [FFmpeg](https://ffmpeg.org/download.html) with `ffprobe`. Put both FFmpeg tools on your PATH.

```bash
npm install -g @gunpowderlabs/transcribe
transcribe --version
transcribe doctor
```

Use the full package name. The unscoped npm package `transcribe` is unrelated. If the only failed check is a missing key, you can still preview a file.

### First recording

Replace `call.mp3` with the path to your recording. Check the output paths and estimated cost before uploading.

```bash
transcribe --dry-run --speakers call.mp3
```

For a new key, install the [Vercel CLI](https://vercel.com/docs/cli) with `npm install -g vercel`. If you already have a Gateway key, you can enter it privately during login.

```bash
transcribe auth login
transcribe auth status
```

When you are ready to send audio and pay for transcription, run `transcribe --speakers call.mp3`. Open `call.txt` for the transcript. Keep `call.transcript.raw.json` to export captions later without another upload.

## Quick reference

| Task | Command |
| --- | --- |
| Preview a batch | `transcribe --dry-run --json "calls/*.mp3"` |
| Label speakers and suggest a spelling | `transcribe --speakers --keyterm "Atlas Sync" call.mp3` |
| Save only text | `transcribe --no-raw-json call.mp3` |
| Use a specific billing profile | `transcribe --profile work call.mp3` |
| Save exports in one directory | `transcribe --output-dir transcripts "calls/*.mp3"` |
| Export saved JSON offline | `transcribe --format txt,md,srt,vtt call.transcript.raw.json` |
| Replace text locally | `transcribe --force call.transcript.raw.json` |
| Request a fresh paid transcript | `transcribe --force call.mp3` |

Run `transcribe --help` for the full interface. Use `--` before paths that start with a dash or match a command, such as `transcribe -- doctor`.

## Sign in

Run `transcribe auth login` in a terminal. Choose how you want to authenticate.

- **Create a dedicated key.** Transcribe reuses your Vercel session or starts `vercel login`. Name your profile, for example `work`. Choose the team to bill and a monthly limit of $5, $10, a custom whole-dollar amount, or no per-key limit. Review both before confirming creation of `transcribe-work`.
- **Use an existing key.** Choose a saved profile, import a configured key, or enter a [Gateway key](https://vercel.com/docs/ai-gateway/authentication-and-byok) at the masked prompt. Vercel shows a new key's secret only once. Reuse requires a saved copy.
- **Run unattended.** Supply `AI_GATEWAY_API_KEY` through your secret manager and skip interactive login. Keep secrets out of chat, command arguments, and version control.

Transcribe verifies a key before selecting its profile. It stores the secret in macOS Keychain, Windows Credential Manager, or Linux Secret Service. Only profile names and local IDs go in `~/.config/transcribe`. Importing leaves the original key in place.

### Choose which team pays

An explicit `--profile NAME` takes priority. If that profile is unavailable, the upload stops. Otherwise the default order is the exported `AI_GATEWAY_API_KEY`, the selected profile, `.env` beside the CLI, then the [deprecated home file](#upgrading).

| Command | Effect |
| --- | --- |
| `transcribe doctor --json` | Check dependencies, credentials, and log access offline. |
| `transcribe auth status --json` | Verify the default key online. For keys created by Transcribe, show the account and team recorded at creation. |
| `transcribe auth status --profile work` | Verify a specific profile without changing the default. |
| `transcribe auth switch` | Select a saved profile after verification. An exported key still takes precedence. |
| `transcribe auth logout --profile work` | Remove the local copy. The Vercel CLI session and remote key stay valid. |
| `transcribe auth revoke --profile work` | Disable a dedicated key for every client and remove its local profile. Requires the matching account, team access, and typing the profile name. |

To revoke a dedicated key, use `revoke` **before** logging out. After logout, manage it in the Vercel dashboard.

### Check your installation

Run both checks in the job environment. Pass the same `--profile NAME` to both if needed. Neither sends audio, runs a model, or writes a log.

- In `doctor`, inspect `checks` and `keySource`. A log warning is nonfatal.
- In `auth status`, look for `authenticated: true`. The CLI calls [GET /v1/credits](https://vercel.com/docs/ai-gateway/sdks-and-apis/rest-api#check-credit-balance) with a 10-second timeout. It omits keys and balances from output. Budgets and model permissions can still limit uploads.
- If authentication fails, check the selected key and permissions. Network failures and rate limits leave validity unknown. If a new key failed verification, check its profile with `auth status` before creating another. If a change has an unknown outcome, check the team's keys in Vercel first.

## Agent skill

Install the optional [Transcribe skill](https://github.com/gunpowderlabs/transcribe/blob/master/skills/transcribe/SKILL.md) for your agent. It covers recording selection, upload consent, cost previews, speaker identification, captions, and recovery.

```bash
npx skills add gunpowderlabs/transcribe --skill transcribe
```

The skill requires the CLI. To use it with a host that accepts skill files directly, attach `skills/transcribe/SKILL.md` from this repository.

## Audio and vocabulary

The CLI accepts individual paths and quoted globs. It sends MP3, WAV, FLAC and Opus directly when they fit. FFmpeg extracts the first audio track for other formats. Repeat `--keyterm "word or phrase"` for each spelling hint. Use `--speakers` to label speaker turns.

## Output

Before the first upload, Transcribe checks the entire batch for collisions and tests each output directory with a temporary file. Previews check permissions without writing. Use `--output-dir` if the source directory is read-only. Rename ambiguous recordings or choose separate directories. Empty transcripts need review. Each file appears after its write completes.

- By default, each new transcription writes `<basename>.txt` and the full Gateway response with word timestamps in `<basename>.transcript.raw.json` beside the input.
- `--no-raw-json` requests segment timing and skips the JSON write. Existing JSON files are left alone. `--raw-json` still works. If both flags appear, the last one wins.
- The CLI preserves existing exports. It checks for text, requested speaker labels, and timed caption cues before skipping. If a check fails, inspect the file and export to a separate directory.
- Transcribe stores diagnostic logs in your user account. On macOS it uses `~/Library/Logs/transcribe`, on Windows `%LOCALAPPDATA%\transcribe\logs`, and on Linux `$XDG_STATE_HOME/transcribe/logs` or `~/.local/state/transcribe/logs`. Set `TRANSCRIBE_LOG_DIR` to override the directory. Relative paths start in the working directory.
- Diagnostic failures produce warnings. Completed outputs and their costs remain in the report.

## Pricing

The Gateway path reports the cost returned by Vercel when available. Previews estimate $0.10 per hour of audio.

## Environment variables

| Variable | Purpose |
| --- | --- |
| `AI_GATEWAY_API_KEY` | Supply the Gateway credential to a job. |
| `TRANSCRIBE_HOME_ENV=0` | Disable the legacy home key fallback. |
| `TRANSCRIBE_LOG_DIR` | Choose a different log directory. |
| `TRANSCRIBE_PROVIDER` | The only supported value is `gateway`. The explicit `--provider gateway` flag wins. |
| `DEBUG_LOGS=true` | Include detailed response metadata in diagnostic logs. |
| `TRANSCRIBE_COMPAT=1` | Use v1 output conventions during v2. |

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

`transcribe --json --dry-run "calls/*.mp3"` prints one JSON document. Check `ok` and the exit status. Each entry in `results` includes `input`, `action`, `files`, `duration` in seconds, `cost` in USD, and `warnings`. Actions are `transcribe`, `render`, `skip` or `failed`. Each failed row has a string `error` and a structured `problem`. Use `reason`, `retryable`, optional `requestId`, `retryAfter` in seconds and `next[].argv` for recovery. A complete failure includes these fields at the top level. Successful batches include `totalCost` in USD. Failed batches report a null total because some requests may have been billed.

### Discover the interface

Run `transcribe --help --json` without credentials to inspect option aliases, values, defaults, repeatability, result and error fields, and exit codes. Use `--format=srt,vtt` or `--format srt,vtt`. Separate repeated keyterms with individual `--keyterm` options.

### Interrupt a batch

Press Ctrl+C once to stop local work and retain completed outputs. The CLI exits 130 for Ctrl+C, 143 for SIGTERM, or 129 for SIGHUP. If a request was in flight, check Gateway activity before submitting it again. A second signal stops immediately. Check `problem.data.completedParts` and run a preview with the same settings to inspect recovery.

## Grok Bot setup

Use a dedicated Gateway key and [Grok Bot's secure secret card](https://docs.grok.com/grok-bot/vault). You can attach the [public skill](#agent-skill) so Grok Bot can [save it as a private skill](https://docs.grok.com/grok-bot/skills-routines-and-automations).

```text
Install @gunpowderlabs/transcribe globally with npm on your cloud computer.
Use Node.js 22 or newer. Ensure ffmpeg, ffprobe, and transcribe are on PATH
in a new shell. Skip interactive login. Run transcribe doctor --json.
If a key is needed, request AI_GATEWAY_API_KEY via the secure secret card.
Keep its value out of chat, command arguments, and logs.

In a fresh shell, report the results of these checks.
- transcribe --version          (2.3 or later)
- transcribe doctor --json      (no failed checks)
- transcribe auth status --json (authenticated: true)

If I attached SKILL.md, save it as a private skill and verify it is enabled.
Report any blockers. Stop before uploading audio or starting a transcription.
```

## Upgrading

Update npm installations with `npm install -g @gunpowderlabs/transcribe@latest`. Run `transcribe --version` to verify which executable your shell finds.

### Changes in 2.3

- `~/.env.local` remains a last resort for `AI_GATEWAY_API_KEY` through v2. The CLI warns when it uses this file and ignores all other settings in it. Run `transcribe auth login` to import your key or export it through your secret manager. Set `TRANSCRIBE_HOME_ENV=0` to disable the fallback now.
- Logs move to [per-user directories](#output). Existing log files stay in place.
- Speaker transcripts keep numbered labels. Agents can assign verified names in a copy without an external helper.

### Upgrade to 2.0

- Successful runs print one absolute file path per line to stdout. Progress, warnings, and receipts go to stderr. A preview prints its plan to stdout.
- With `--json`, read one document. Success and partial results go to stdout. A complete failure goes to stderr. Check the exit code even when stdout contains a report.
- Exit 0 means success, 1 means an operational failure or partial batch, and 2 means missing input or invalid syntax. Unknown options now fail before file matching. Use `--` before filenames beginning with a dash.
- During 2.x, set `TRANSCRIBE_COMPAT=1` to keep the previous report streams, human table on stdout and exit 1 for usage errors while migrating scripts. Safety checks still apply.

## Contributing

To develop from source, install Git and [Bun](https://bun.sh/) alongside the runtime prerequisites.

```bash
git clone https://github.com/gunpowderlabs/transcribe.git
cd transcribe
bun install --frozen-lockfile
bun run ci
node transcribe.js --version
```

Run CI locally before committing. The suite uses synthetic audio, mock Gateway responses, and an offline npm package check. Use `bun link` if you want the global command to follow this checkout. Keep the checkout in place while linked. To update a clean checkout, run `git pull --ff-only` and repeat the install and test commands.

## License

[MIT](LICENSE)
