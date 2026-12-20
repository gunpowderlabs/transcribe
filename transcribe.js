#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import chalk from 'chalk';
import ora from 'ora';
import Table from 'cli-table3';
import { loadCliEnv, normalizeProvider, parseArgs } from './lib.js';
import { planJobs, previewJob, runJob } from './jobs.js';

const root = path.dirname(fileURLToPath(import.meta.url));
loadCliEnv(root);

const usage = `Usage: transcribe [options] recording.mp3 "calls/*.mp3"
  --provider gateway    Use Microsoft MAI-Transcribe-2.5 (default)
  --speakers            Enable speaker diarization
  --raw-json            Save the response with word timestamps (default)
  --no-raw-json         Omit the raw response
  --keyterm <phrase>    Supply a vocabulary hint (repeatable)
  --format <list>       Select txt (default), md, srt, vtt. Separate with commas
  --dry-run             Preview uploads, local work and cost without writes
  --force               Replace outputs. Media inputs incur a new request
  --output-dir <dir>    Write transcripts to this directory
  --version             Print the CLI version`;

function report(rows, logFile, seconds) {
  const table = new Table({ head: ['File', 'Status', 'Minutes', 'Cost', 'Model'] });
  let total = 0;
  let duration = 0;
  for (const row of rows) {
    total += row.cost;
    duration += row.duration;
    table.push([path.basename(row.input), row.action, (row.duration / 60).toFixed(2),
      '$' + row.cost.toFixed(4), row.model ?? '-']);
  }
  console.log(table.toString());
  console.log(`${rows.length} files, ${(duration / 60).toFixed(2)} minutes, $${total.toFixed(4)} estimated, ${seconds.toFixed(1)}s`);
  if (logFile) console.log(`Log: ${logFile}`);
}

async function main(args) {
  const options = parseArgs(args);
  if (options.version) {
    console.log(JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version);
    return;
  }
  if (!args.some(arg => arg === '--provider' || arg.startsWith('--provider='))) {
    normalizeProvider(process.env.TRANSCRIBE_PROVIDER);
  }
  if (!options.filePatterns.length) throw new Error('Please provide at least one file path or pattern');
  console.log(chalk.blue('TRANSCRIPTION CLI (Vercel AI Gateway)'));
  const jobs = await planJobs(options);
  if (options.dryRun) {
    const rows = [];
    for (const job of jobs) {
      const row = await previewJob(job, options);
      console.log(`${row.action} ${row.input} => ${row.files.join(', ')}`);
      rows.push(row);
    }
    report(rows, null, 0);
    return;
  }
  if (jobs.some(job => job.action === 'transcribe') && !process.env.AI_GATEWAY_API_KEY) {
    throw new Error('Missing Vercel AI Gateway API key. Set AI_GATEWAY_API_KEY.');
  }

  const start = Date.now();
  const dir = process.env.TRANSCRIBE_LOG_DIR || path.join(root, 'logs');
  const logFile = path.resolve(dir, `transcribe-${new Date().toISOString().replace(/[:.]/g, '-')}-${process.pid}.log`);
  fs.mkdirSync(dir, { recursive: true });
  const rows = [];
  const spinner = ora();
  for (const job of jobs) {
    spinner.start(`${job.action}: ${job.input}`);
    let row;
    try {
      row = await runJob(job, options);
      spinner.succeed(`${row.action}: ${row.files.join(', ')}`);
      for (const message of row.warnings) console.warn(chalk.yellow(`Warning: ${message}`));
      if (options.speakers && row.action !== 'skip' && row.files.includes(job.text)) {
        console.log(`To assign speaker names, run: assign-speakers "${job.text}"`);
      }
    } catch (error) {
      spinner.fail(`${job.input}: ${error.message}`);
      row = { input: job.input, action: 'failed', error: error.message, files: [], duration: 0, cost: 0 };
      process.exitCode = 1;
    }
    if (process.env.DEBUG_LOGS !== 'true') delete row.debug;
    rows.push(row);
    fs.appendFileSync(logFile, JSON.stringify({ time: new Date(), ...row }) + '\n', { mode: 0o600 });
  }
  report(rows, logFile, (Date.now() - start) / 1000);
}

main(process.argv.slice(2)).catch(error => {
  console.error(error.message);
  console.log(usage);
  process.exitCode = 1;
});
