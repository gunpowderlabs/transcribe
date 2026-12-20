---
name: transcribe
description: Transcribe local audio or video, label speakers, or export saved Transcribe responses as text, Markdown, SRT, or WebVTT. Use for recordings, timestamps, captions, and custom vocabulary. New transcriptions use Microsoft MAI-Transcribe-2.5 through Vercel AI Gateway.
---

# Transcribe recordings

## Check the request

Identify the recordings, requested formats, destination, and whether the user needs speaker labels. Check for existing transcripts and matching `*.transcript.raw.json` files first. Preserve manual edits.

New transcriptions send audio to Microsoft through Vercel AI Gateway and can incur charges. Honor restrictions on uploads, providers, and budget. If permission to send the recording is unclear, preview the work and ask before uploading. For local-only requests, pass the saved JSON directly. If it is missing, explain what is needed.

## Check setup

Run `transcribe --version` and `transcribe --help --json`. Use [@gunpowderlabs/transcribe](https://github.com/gunpowderlabs/transcribe#installation) v2.3 or later. The npm package named `transcribe` serves a different purpose.

- For setup, run `transcribe doctor --json`. Check Node.js, FFmpeg, and ffprobe. A log warning is nonfatal. Previews and exports from saved responses need no credentials.
- For uploads, verify the intended key with `transcribe auth status --json` in the job environment. Require `authenticated: true`. This read-only check sends no audio. Stop here if the request is only to set up the CLI.
- For a specific billing profile, pass `--profile NAME` to both checks, previews, uploads, and retries. An exported `AI_GATEWAY_API_KEY` overrides the saved default. Check `keySource` and any warnings. Resolve a mismatch before uploading.
- For interactive setup, the user can run `transcribe auth login` to choose a profile, enter a key privately, or sign in with Vercel and approve a team and budget. For unattended use, configure `AI_GATEWAY_API_KEY` through the host's secret manager. Keep keys out of arguments, chat, and logs.

## Preview and run

Use the same options for the preview and the final command. Replace sample paths and vocabulary with the user's own. Quote globs. Add `--` before filenames that start with a dash or match a command.

```bash
transcribe --dry-run --json --speakers --keyterm "Atlas" "calls/*.mp3"
transcribe --json --speakers --keyterm "Atlas" "calls/*.mp3"
```

Inspect `results[].action`, `changes`, warnings, and estimated cost. Only `transcribe` can upload audio. A `skip` preserves a file and a `render` creates exports locally. Use `--output-dir` to avoid collisions. Repeat `--keyterm` for confirmed spellings. Omit `--speakers` for plain text.

New transcriptions save text and a full response with word timestamps by default. Use `--no-raw-json` when the user opts out. Treat all outputs as private. For offline exports, use the raw file as input.

```bash
transcribe --json --format md,srt,vtt call.transcript.raw.json
```

## Verify and recover

Read JSON from stdout on success or partial completion and stderr on complete failure. Inspect the exit code, each result's `files`, and any `problem`. Check transcript coverage, speaker labels, and caption timing against the recording. Report output paths, warnings, and whether the run uploaded audio.

When naming speakers, use introductions and corroborated context. Make changes in a copy. Keep uncertain labels anonymous. Speaker IDs restart in each part of a split recording.

Check Gateway activity before retrying an interrupted or uncertain upload. Preserve completed files and checkpoints. Preview the same inputs and options to resume. With media, `--force` can incur a new charge. With raw JSON, it replaces exports locally. Use it only for an intended replacement.
