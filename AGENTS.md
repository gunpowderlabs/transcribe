# Microsoft transcription CLI

## Verification

- Install with `bun install --frozen-lockfile`. Run `bun run ci` before each commit.
- Use local fixtures and mocked Gateway responses for tests. A real upload requires authorization for the recording.
- Use `transcribe --speakers recording.mp3` for a new speaker transcript.

## Code Style
- **TypeScript**: Use strong typing throughout
- **Naming**: Classes (PascalCase), methods/functions (camelCase), constants (UPPER_SNAKE_CASE)
- **Documentation**: Use JSDoc comments for all public methods and classes
- **Error Handling**: Throw specific error types, use try/catch blocks appropriately
- **Imports**: Group by type (core, third-party, internal), use named exports
- **Formatting**: 2-space indentation, semicolons, single quotes
- **Structure**: Maintain modular architecture with clear separation of concerns
- **Environment**: Use dotenv for configuration, set AI_GATEWAY_API_KEY for Microsoft MAI-Transcribe-2.5 via Vercel AI Gateway
