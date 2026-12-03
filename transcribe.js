#!/usr/bin/env node

// Suppress the punycode deprecation warning
process.emitWarning = (warning, ...args) => {
  if (typeof warning === 'string' && warning.includes('punycode')) {
    return;
  }
  return process._originalEmitWarning(warning, ...args);
};
process._originalEmitWarning = process.emitWarning;

import { createClient } from '@deepgram/sdk';
import { AssemblyAI } from 'assemblyai';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { glob } from 'glob';
import util from 'util';
import chalk from 'chalk';
import ora from 'ora';
import Table from 'cli-table3';
import cliProgress from 'cli-progress';
import { transcribeWithGateway } from './gateway.js';
import {
  ASSEMBLYAI_API_KEY_ENV_VARS,
  buildDeepgramOptions,
  buildAssemblyAIOptions,
  calculateAssemblyAICost,
  calculateCost,
  deriveOutputPath,
  DEFAULT_ASSEMBLYAI_BASE_URL,
  DEFAULT_DIARIZE_MODEL,
  DEFAULT_PROVIDER,
  formatAssemblyAITranscript,
  formatTranscript,
  getAssemblyAIApiKey,
  loadCliEnv,
  normalizeProvider,
  parseArgs,
} from './lib.js';

// Get the directory name
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
loadCliEnv(__dirname);
const PACKAGE_JSON = JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8'));
const VERSION = PACKAGE_JSON.version;

// Create logs directory if it doesn't exist
const LOGS_DIR = process.env.TRANSCRIBE_LOG_DIR
  ? path.resolve(process.env.TRANSCRIBE_LOG_DIR)
  : path.join(__dirname, 'logs');
if (!fs.existsSync(LOGS_DIR)) {
  fs.mkdirSync(LOGS_DIR, { recursive: true });
}

// Set up log file
const LOG_FILE = path.join(LOGS_DIR, `transcribe-${new Date().toISOString().replace(/[:.]/g, '-')}.log`);

// Create a write stream to the log file
const logStream = fs.createWriteStream(LOG_FILE, { flags: 'a' });

// CLI spinner for showing progress
const spinner = ora({
  text: 'Starting transcription...',
  color: 'blue',
  spinner: 'dots'
});

// Progress bar for batch processing
const multibar = new cliProgress.MultiBar({
  clearOnComplete: false,
  hideCursor: true,
  format: ' {bar} | {filename} | {percentage}% | {value}/{total} seconds'
}, cliProgress.Presets.shades_grey);

// Status object for the CLI
const cliStatus = {
  isProcessing: false,
  currentFile: null,
  progressBar: null,
  filesProcessed: 0,
  totalFiles: 0,
  totalCost: 0,
  fileResults: []
};

// Enhanced logger that writes to both console and file with timestamps and colors
const logger = {
  // File logging only
  fileLog: function(message) {
    const timestamp = new Date().toISOString();
    const logMessage = `[${timestamp}] ${message}`;
    logStream.write(logMessage + '\n');
  },
  
  // Both console and file
  log: function(...args) {
    const timestamp = new Date().toISOString();
    const message = util.format(...args);
    const logMessage = `[${timestamp}] ${message}`;
    
    // If we're currently processing a file, use the spinner
    if (cliStatus.isProcessing) {
      spinner.text = message;
    } else {
      console.log(chalk.blue(message));
    }
    
    // Write to file
    logStream.write(logMessage + '\n');
  },
  
  // Success message (green)
  success: function(...args) {
    const timestamp = new Date().toISOString();
    const message = util.format(...args);
    const logMessage = `[${timestamp}] SUCCESS: ${message}`;
    
    if (!cliStatus.isProcessing) {
      console.log(chalk.green(message));
    }
    
    // Write to file
    logStream.write(logMessage + '\n');
  },
  
  // Information message (cyan)
  info: function(...args) {
    const timestamp = new Date().toISOString();
    const message = util.format(...args);
    const logMessage = `[${timestamp}] INFO: ${message}`;
    
    if (!cliStatus.isProcessing) {
      console.log(chalk.cyan(message));
    }
    
    // Write to file
    logStream.write(logMessage + '\n');
  },
  
  // Warning message (yellow)
  warn: function(...args) {
    const timestamp = new Date().toISOString();
    const message = util.format(...args);
    const logMessage = `[${timestamp}] WARNING: ${message}`;
    
    // Always show warnings
    spinner.stop();
    console.log(chalk.yellow('⚠️  ' + message));
    if (cliStatus.isProcessing) {
      spinner.start();
    }
    
    // Write to file
    logStream.write(logMessage + '\n');
  },
  
  // Error message (red)
  error: function(...args) {
    const timestamp = new Date().toISOString();
    const message = util.format(...args);
    const logMessage = `[${timestamp}] ERROR: ${message}`;
    
    // Always show errors
    spinner.stop();
    console.error(chalk.red('❌ ' + message));
    if (cliStatus.isProcessing) {
      spinner.start();
    }
    
    // Write to file
    logStream.write(logMessage + '\n');
  }
};

const PROVIDER_LABELS = {
  gateway: 'Vercel AI Gateway',
  deepgram: 'Deepgram',
  assembly: 'AssemblyAI',
};

function getProviderLabel(provider) {
  return PROVIDER_LABELS[provider] || provider;
}

function getProviderApiKey(provider) {
  if (provider === 'gateway') return process.env.AI_GATEWAY_API_KEY;
  if (provider === 'assembly') {
    return getAssemblyAIApiKey();
  }

  return process.env.DEEPGRAM_API_KEY || null;
}

function getMissingApiKeyMessage(provider) {
  if (provider === 'gateway') {
    return 'Missing Vercel AI Gateway API key. Set AI_GATEWAY_API_KEY in ~/.env.local or your environment.';
  }
  if (provider === 'assembly') {
    return `Missing AssemblyAI API key. Set ${ASSEMBLYAI_API_KEY_ENV_VARS.join(' or ')} in ~/.env.local or your environment.`;
  }

  return 'Missing Deepgram API key. Set DEEPGRAM_API_KEY in .env or your environment.';
}

function getAssemblyAIModelUsed(transcript) {
  return transcript.speech_model_used ||
    transcript.json_response?.speech_model_used ||
    transcript.speech_model ||
    transcript.json_response?.speech_model ||
    null;
}

function getAssemblyAIDurationSeconds(transcript) {
  return Number(
    transcript.audio_duration ||
    transcript.json_response?.audio_duration ||
    transcript.audio_duration_seconds ||
    0
  );
}

async function transcribeWithDeepgram(fileBuffer, options) {
  const apiKey = getProviderApiKey('deepgram');
  if (!apiKey) {
    throw new Error(getMissingApiKeyMessage('deepgram'));
  }

  const deepgram = createClient(apiKey);
  const deepgramOptions = buildDeepgramOptions(options);
  const { result, error } = await deepgram.listen.prerecorded.transcribeFile(
    fileBuffer,
    deepgramOptions
  );

  if (error) throw error;

  const alternative = result.results.channels[0].alternatives[0];
  const transcript = alternative.transcript;
  const paragraphs = alternative.paragraphs?.paragraphs || [];
  const words = alternative.words || [];

  const formattedText = formatTranscript({
    transcript,
    paragraphs,
    words,
    speakers: options.speakers,
  });

  const costInfo = calculateCost(result.metadata.duration, result.metadata.model_info);

  return {
    formattedText,
    duration: result.metadata.duration,
    costInfo,
    debugMetadata: {
      duration: result.metadata.duration,
      channels: result.metadata.channels,
      model: result.metadata.model_info,
      request_id: result.metadata.request_id,
      diarize_model: options.speakers ? DEFAULT_DIARIZE_MODEL : undefined,
    },
  };
}

async function transcribeWithAssemblyAI(inputFilePath, options) {
  const apiKey = getProviderApiKey('assembly');
  if (!apiKey) {
    throw new Error(getMissingApiKeyMessage('assembly'));
  }

  const client = new AssemblyAI({
    apiKey,
    baseUrl: process.env.ASSEMBLYAI_BASE_URL || DEFAULT_ASSEMBLYAI_BASE_URL,
  });
  const transcript = await client.transcripts.transcribe({
    audio: inputFilePath,
    ...buildAssemblyAIOptions(options),
  });

  if (transcript.status === 'error') {
    throw new Error(`AssemblyAI transcription failed: ${transcript.error || 'unknown error'}`);
  }

  const duration = getAssemblyAIDurationSeconds(transcript);
  const model = getAssemblyAIModelUsed(transcript);
  const costInfo = calculateAssemblyAICost(duration, model, {
    speakers: options.speakers,
  });
  const formattedText = formatAssemblyAITranscript(transcript, {
    speakers: options.speakers,
  });

  return {
    formattedText,
    duration,
    costInfo,
    debugMetadata: {
      id: transcript.id,
      status: transcript.status,
      speech_model_used: model,
      audio_duration: duration,
      base_url: process.env.ASSEMBLYAI_BASE_URL || DEFAULT_ASSEMBLYAI_BASE_URL,
      speaker_labels: options.speakers,
    },
  };
}

const transcribeFile = async (inputFilePath, options = {}) => {
  const provider = options.provider || DEFAULT_PROVIDER;
  const providerName = getProviderLabel(provider);

  // Set status for UI updates
  cliStatus.isProcessing = true;
  cliStatus.currentFile = path.basename(inputFilePath);

  // Check if transcript already exists
  const outputPath = deriveOutputPath(inputFilePath);
  if (fs.existsSync(outputPath)) {
    // Skip file if transcript already exists
    spinner.info(chalk.cyan(`Skipped: ${cliStatus.currentFile} (transcript already exists)`));
    logger.fileLog(`Skipped transcription of ${inputFilePath} - transcript already exists at ${outputPath}`);
    cliStatus.isProcessing = false;
    cliStatus.filesProcessed++;
    
    // Try to get the file stats to add to the summary if available
    try {
      const fileStats = fs.statSync(inputFilePath);
      const fileSizeMB = (fileStats.size / (1024 * 1024)).toFixed(2);
      const transcriptContent = fs.readFileSync(outputPath, 'utf8');
      
      // Add to results with estimated values
      cliStatus.fileResults.push({
        file: inputFilePath,
        filename: path.basename(inputFilePath),
        provider: providerName,
        cost: 0, // No cost since we're skipping
        duration: 0, // We don't know without processing
        model: 'skipped',
        fileSize: fileSizeMB,
        charactersGenerated: transcriptContent.length,
        skipped: true
      });
    } catch (err) {
      logger.fileLog(`Error getting file stats for skipped file ${inputFilePath}: ${err.message}`);
    }
    
    return true;
  }
  
  // Start the spinner
  spinner.text = `Processing: ${cliStatus.currentFile}`;
  spinner.start();
  
  // Log to file only
  logger.fileLog(`Processing: ${inputFilePath}`);

  try {
    // Read the file and get its stats
    spinner.text = `Reading file stats: ${cliStatus.currentFile}`;
    const fileStats = fs.statSync(inputFilePath);
    const fileSizeMB = (fileStats.size / (1024 * 1024)).toFixed(2);
    
    // Update spinner with file size info
    spinner.text = `Sending ${fileSizeMB} MB to ${providerName} API: ${cliStatus.currentFile}`;

    if (options.speakers) {
      spinner.text = `Sending ${fileSizeMB} MB to ${providerName} API with speaker diarization: ${cliStatus.currentFile}`;
    }

    let transcriptionResult;
    switch (provider) {
      case 'gateway':
        transcriptionResult = await transcribeWithGateway(inputFilePath, options, getProviderApiKey(provider));
        break;
      case 'assembly':
        transcriptionResult = await transcribeWithAssemblyAI(inputFilePath, options);
        break;
      case 'deepgram':
        transcriptionResult = await transcribeWithDeepgram(fs.readFileSync(inputFilePath), options);
        break;
    }
    const { costInfo, duration, formattedText } = transcriptionResult;
    
    if (options.rawJson) {
      const rawPath = outputPath.replace(/\.txt$/, '.transcript.raw.json');
      fs.writeFileSync(rawPath, JSON.stringify(transcriptionResult.rawResponse, null, 2) + '\n', { mode: 0o600 });
      logger.fileLog(`Raw transcript saved to: ${rawPath}`);
    }
    fs.writeFileSync(outputPath, formattedText);

    // Store result in CLI status for batch summary
    cliStatus.fileResults.push({
      file: inputFilePath,
      filename: path.basename(inputFilePath),
      provider: providerName,
      cost: costInfo.estimatedCost,
      duration,
      model: costInfo.model,
      fileSize: fileSizeMB,
      charactersGenerated: formattedText.length,
      speakers: options.speakers
    });
    cliStatus.totalCost += costInfo.estimatedCost;
    cliStatus.filesProcessed++;
    
    // Create a success message that indicates if speaker diarization was used
    const speakerInfo = options.speakers ? ' with speaker diarization' : '';
    
    // Update spinner with success message
    spinner.succeed(chalk.green(`Processed via ${providerName}${speakerInfo}: ${cliStatus.currentFile} (${(duration / 60).toFixed(2)} min, $${costInfo.estimatedCost.toFixed(4)})`));
    
    // If speakers flag is set, inform user to run assign-speakers tool
    if (options.speakers) {
      console.log(chalk.yellow(`  → To assign speaker names, run: assign-speakers "${outputPath}"`));
      logger.fileLog(`Speaker diarization complete via ${providerName}. Run 'assign-speakers "${outputPath}"' to assign speaker names.`);
    }
    cliStatus.isProcessing = false;
    
    // Log detailed info to file
    logger.fileLog(`Transcription complete for ${inputFilePath}`);
    logger.fileLog(`Provider: ${providerName}`);
    logger.fileLog(`Duration: ${duration.toFixed(2)} seconds (${(duration / 60).toFixed(2)} minutes)`);
    logger.fileLog(`Model: ${costInfo.model}`);
    logger.fileLog(`Speaker Diarization: ${options.speakers ? 'Enabled' : 'Disabled'}`);
    logger.fileLog(`Cost: $${costInfo.estimatedCost.toFixed(4)} ($${costInfo.pricePerMinute.toFixed(4)}/minute)`);
    logger.fileLog(`File size: ${fileSizeMB} MB`);
    logger.fileLog(`Transcript saved to: ${outputPath} (${formattedText.length} characters)`);
    
    // Include full metadata in debug logs
    if (process.env.DEBUG_LOGS === 'true') {
      logger.fileLog(`Full Metadata: ${JSON.stringify(transcriptionResult.debugMetadata, null, 2)}`);
    }
    
    return true;
  } catch (err) {
    spinner.fail(chalk.red(`Failed: ${cliStatus.currentFile}`));
    logger.error(`Error during transcription of ${inputFilePath}:`, err);
    cliStatus.isProcessing = false;
    return false;
  }
};

// Main function to process files
const processFiles = async () => {
  // Parse command line arguments
  let options;

  try {
    options = parseArgs(process.argv.slice(2));
  } catch (err) {
    logger.error(err.message);
    console.log('\n' + chalk.yellow('Usage: node transcribe.js [options] "*.mp3"'));
    console.log(chalk.yellow('Options:'));
    console.log(chalk.yellow(`  --provider <gateway|assembly|deepgram>    Default: ${DEFAULT_PROVIDER}`));
    console.log(chalk.yellow('  --speakers    Enable speaker diarization'));
    console.log(chalk.yellow('  --raw-json    Save the Gateway response with word timestamps'));
    console.log(chalk.yellow('  --keyterm     Bias Gateway transcription toward a word or phrase (repeatable)'));
    console.log(chalk.yellow('  --version     Print the CLI version'));
    logStream.end();
    process.exit(1);
  }

  const hasProviderFlag = process.argv.slice(2).some((arg) =>
    arg === '--provider' || arg.startsWith('--provider=')
  );

  if (!hasProviderFlag && process.env.TRANSCRIBE_PROVIDER) {
    try {
      options.provider = normalizeProvider(process.env.TRANSCRIBE_PROVIDER);
    } catch (err) {
      logger.error(err.message);
      logStream.end();
      process.exit(1);
    }
  }

  if (options.version) {
    console.log(VERSION);
    logStream.end();
    return;
  }

  ensureGitignore();

  // Clear the screen for a clean UI
  process.stdout.write('\x1Bc');
  
  // Display a fancy header
  const providerName = getProviderLabel(options.provider);
  console.log(chalk.bold.blue(`\n📝 TRANSCRIPTION CLI (${providerName}) 📝`));
  console.log(chalk.blue('─'.repeat(50)));
  
  // Log startup info
  logger.info(`${providerName} Transcription Started`);
  logger.fileLog(`Logging to file: ${LOG_FILE}`);
  
  if (options.filePatterns.length === 0) {
    logger.error("Please provide at least one file path or pattern as an argument");
    console.log('\n' + chalk.yellow('Usage: node transcribe.js [options] "*.mp3"'));
    console.log(chalk.yellow('Options:'));
    console.log(chalk.yellow(`  --provider <gateway|assembly|deepgram>    Default: ${DEFAULT_PROVIDER}`));
    console.log(chalk.yellow('  --speakers    Enable speaker diarization'));
    console.log(chalk.yellow('  --raw-json    Save the Gateway response with word timestamps'));
    console.log(chalk.yellow('  --keyterm     Bias Gateway transcription toward a word or phrase (repeatable)'));
    console.log(chalk.yellow('  --version     Print the CLI version'));
    process.exit(1);
  }

  if (options.provider !== 'gateway' && (options.rawJson || options.keyterms?.length)) {
    logger.error('--raw-json and --keyterm require the Gateway provider.');
    process.exitCode = 1;
    logStream.end();
    return;
  }

  // Log options being used
  logger.info(`Provider: ${providerName}`);
  if (options.speakers) {
    const diarizationDetail = options.provider === 'deepgram'
      ? ` (${DEFAULT_DIARIZE_MODEL})`
      : '';
    logger.info(`Speaker diarization enabled${diarizationDetail}`);
  }
  
  logger.info(`Processing patterns: ${options.filePatterns.join(', ')}`);

  // Expand all glob patterns into file paths
  spinner.start('Finding files to process...');
  let filesToProcess = [];
  
  for (const pattern of options.filePatterns) {
    // If it's a direct file path that exists, add it
    if (fs.existsSync(pattern) && fs.statSync(pattern).isFile()) {
      filesToProcess.push(pattern);
      spinner.text = `Found ${filesToProcess.length} files to process...`;
    } 
    // Otherwise treat it as a glob pattern
    else {
      const matches = await glob(pattern);
      logger.fileLog(`Pattern '${pattern}' matched ${matches.length} files`);
      filesToProcess = filesToProcess.concat(matches);
      spinner.text = `Found ${filesToProcess.length} files to process...`;
    }
  }
  
  if (filesToProcess.length === 0) {
    spinner.fail(chalk.red("No matching files found for the provided patterns"));
    process.exit(1);
  }

  const hasFilesToTranscribe = filesToProcess.some((file) =>
    !fs.existsSync(deriveOutputPath(file))
  );

  if (hasFilesToTranscribe && !getProviderApiKey(options.provider)) {
    logger.error(getMissingApiKeyMessage(options.provider));
    process.exit(1);
  }
  
  // Initialize CLI status
  cliStatus.totalFiles = filesToProcess.length;
  
  // Success message about files found
  spinner.succeed(chalk.green(`Found ${filesToProcess.length} files to process`));
  
  // Process each file
  const startTime = Date.now();
  
  // Process files in sequence
  for (const file of filesToProcess) {
    try {
      await transcribeFile(file, options);
    } catch (err) {
      logger.error(`Unexpected error processing ${file}: ${err}`);
    }
  }
  
  const processingDuration = (Date.now() - startTime) / 1000;
  
  // Calculate total duration
  const totalDuration = cliStatus.fileResults.reduce((sum, result) => sum + result.duration, 0);
  
  // Clear the space for summary
  console.log('\n\n');
  
  // Create a summary table
  const summaryTable = new Table({
    head: [
      chalk.blue.bold('Summary Metric'), 
      chalk.blue.bold('Value')
    ],
    style: { head: [], border: [] }
  });
  
  // Add rows to the summary table
  summaryTable.push(
    ['Files Processed', `${chalk.green(cliStatus.filesProcessed)} of ${cliStatus.totalFiles}`],
    ['Provider', `${chalk.cyan(providerName)}`],
    ['Total Audio Duration', `${chalk.yellow((totalDuration / 60).toFixed(2))} minutes`],
    ['Total Processing Time', `${chalk.yellow(processingDuration.toFixed(2))} seconds`],
    ['Total Estimated Cost', `${chalk.green('$' + cliStatus.totalCost.toFixed(4))}`],
    ['Log File', `${chalk.cyan(LOG_FILE)}`]
  );
  
  // Print the summary table with a title
  console.log(chalk.bold.blue('\n📊 TRANSCRIPTION SUMMARY 📊'));
  console.log(summaryTable.toString());
  
  // Create a table for file details if there are results
  if (cliStatus.fileResults.length > 0) {
    console.log(chalk.bold.blue('\n📋 FILE BREAKDOWN 📋'));
    
    const fileTable = new Table({
      head: [
        chalk.blue.bold('File'), 
        chalk.blue.bold('Status'),
        chalk.blue.bold('Provider'),
        chalk.blue.bold('Duration (min)'), 
        chalk.blue.bold('Cost'), 
        chalk.blue.bold('Size (MB)'),
        chalk.blue.bold('Model'),
        chalk.blue.bold('Speakers')
      ],
      style: { head: [], border: [] },
      colWidths: [30, 10, 12, 15, 15, 12, 18, 10]
    });
    
    // Sort by cost (most expensive first)
    cliStatus.fileResults.sort((a, b) => b.cost - a.cost);
    
    // Add rows for each file
    cliStatus.fileResults.forEach(result => {
      const status = result.skipped ? chalk.cyan('Skipped') : chalk.green('Processed');
      const duration = result.skipped ? '-' : chalk.yellow((result.duration / 60).toFixed(2));
      const cost = result.skipped ? '$0.0000' : chalk.green('$' + result.cost.toFixed(4));
      const speakers = result.skipped ? '-' : (result.speakers ? chalk.green('Yes') : chalk.yellow('No'));
      
      fileTable.push([
        chalk.white(result.filename),
        status,
        chalk.cyan(result.provider),
        duration,
        cost,
        chalk.cyan(result.fileSize),
        chalk.magenta(result.model),
        speakers
      ]);
    });
    
    // Print the file table
    console.log(fileTable.toString());
  }
  
  // Final success message
  if (cliStatus.filesProcessed < cliStatus.totalFiles) {
    console.log('\n' + chalk.red.bold('Transcription failed for one or more files.'));
    process.exitCode = 1;
  } else {
    console.log('\n' + chalk.green.bold('✨ Transcription complete! ✨'));
  }
  console.log(chalk.blue('─'.repeat(50)) + '\n');
  
  // Log to file for record keeping
  logger.fileLog(`\n===== Transcription Summary =====`);
  logger.fileLog(`Files processed: ${cliStatus.filesProcessed} of ${cliStatus.totalFiles}`);
  logger.fileLog(`Total audio duration: ${(totalDuration / 60).toFixed(2)} minutes`);
  logger.fileLog(`Total processing time: ${processingDuration.toFixed(2)} seconds`);
  logger.fileLog(`Total estimated cost: $${cliStatus.totalCost.toFixed(4)}`);
  
  // Close the log stream
  logStream.end();
};

function ensureGitignore() {
  // Create .gitignore if it doesn't exist
  const GITIGNORE_PATH = path.join(__dirname, '.gitignore');
  if (!fs.existsSync(GITIGNORE_PATH)) {
    fs.writeFileSync(GITIGNORE_PATH, 'node_modules/\n.env\nlogs/\n');
    console.log('Created .gitignore file');
  } else {
    // Append logs/ to .gitignore if not already present
    const gitignoreContent = fs.readFileSync(GITIGNORE_PATH, 'utf8');
    if (!gitignoreContent.includes('logs/')) {
      fs.appendFileSync(GITIGNORE_PATH, 'logs/\n');
      console.log('Added logs/ to .gitignore file');
    }
  }
}

// Handle process termination to ensure logs are written
process.on('exit', () => {
  logStream.end();
});

// Run the main function
processFiles();
