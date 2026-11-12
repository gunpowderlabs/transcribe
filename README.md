# Transcription CLI

A command-line tool for batch transcribing audio files using Deepgram or AssemblyAI.

AssemblyAI is the default provider, using Universal-3.5 Pro with Universal-2 as a fallback for languages it does not support. Use `--provider deepgram` to select Deepgram instead.

## Features

- Transcribe individual files or batches using glob patterns
- Choose Deepgram or AssemblyAI as the transcription provider
- Smart formatting with paragraph segmentation
- Speaker diarization via the `--speakers` flag
- Progress tracking and detailed logs
- Cost estimation based on the selected provider's pricing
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

3. Create a `.env` file or add keys to `~/.env.local`:
   ```
   DEEPGRAM_API_KEY=your_api_key_here
   ASSEMBLYAI_API_KEY=your_api_key_here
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

Transcribe with Deepgram:
```bash
bun transcribe.js --provider deepgram path/to/audio.mp3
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

By default, this sends `speaker_labels=true` to AssemblyAI and formats the transcript from the returned utterances with "Speaker A:", "Speaker B:", etc. prefixes.

With `--provider deepgram`, `--speakers` sends `diarize_model=latest` to Deepgram and formats the transcript with "Speaker 0:", "Speaker 1:", etc. prefixes.

### If Installed Globally

```bash
transcribe "*.mp3"
transcribe --provider deepgram "*.mp3"
```

## Output

- Transcript files are saved with the same name as the input file plus `.txt` extension
- Log files are stored in the `logs/` directory with timestamps. Set `TRANSCRIBE_LOG_DIR` to override the directory (relative paths resolve from the working directory); missing directories are created automatically.
- Console output provides real-time status and summary statistics

## Pricing

The tool calculates estimated costs based on Deepgram's pricing (as of March 2025):

| Model | Price per Minute |
|-------|------------------|
| nova-2 | $0.0043 |
| nova-3 | $0.0069 |
| enhanced | $0.015 |
| whisper | $0.0209 |

For AssemblyAI, the tool estimates costs using the current pre-recorded pricing listed in July 2026:

| Model or Feature | Price per Minute |
|------------------|------------------|
| universal-3-5-pro | $0.0035 |
| universal-2 | $0.0025 |
| Speaker diarization add-on | $0.0003 |

## Environment Variables

- `DEEPGRAM_API_KEY`: Your Deepgram API key for `--provider deepgram`
- `ASSEMBLYAI_API_KEY`: Your AssemblyAI API key for the default provider (`assembly`)
- `TRANSCRIBE_PROVIDER`: Optional default provider override, either `deepgram` or `assembly`; `--provider` takes precedence
- `ASSEMBLYAI_BASE_URL`: Optional AssemblyAI REST base URL override, for example `https://api.eu.assemblyai.com`
- `DEBUG_LOGS`: Set to 'true' to enable detailed metadata logging (optional)

## License

MIT

## Contributing

Contributions are welcome! Please feel free to submit a Pull Request.
