# Transcription CLI

A command-line tool for batch transcribing recordings with Microsoft MAI-Transcribe-2.5 (`microsoft/mai-transcribe-2.5`) through Vercel AI Gateway. AssemblyAI and Deepgram are temporarily disabled.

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
   git clone https://github.com/yourusername/transcribe.git
   cd transcribe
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

The Gateway path sends MP3, WAV, FLAC, and Opus files directly. It uses FFmpeg to extract or convert audio from other media formats, including MP4 and M4A. With `--speakers` it writes speaker turns from Microsoft's returned speaker IDs. Use `--raw-json` to also save `<basename>.transcript.raw.json` with word timestamps, and repeat `--keyterm "word or phrase"` for each vocabulary hint. These options apply to new transcriptions.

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

- Transcript files are saved with the same name as the input file plus `.txt` extension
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
