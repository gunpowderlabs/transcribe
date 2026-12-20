#!/usr/bin/env node

import { failedRow, failure, problem } from './errors.js';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import chalk from 'chalk';
import ora from 'ora';
import Table from 'cli-table3';
import { loadCliEnv, outputMode, parseArgs } from './lib.js';
import { planJobs, previewJob, runJob } from './jobs.js';

const root = path.dirname(fileURLToPath(import.meta.url));


const usage = `Usage: transcribe [options] recording.mp3 "calls/*.mp3"
  --provider gateway    Use Microsoft MAI-Transcribe-2.5 (default)
  --speakers            Enable speaker diarization
  --raw-json            Save the response with word timestamps (default)
  --no-raw-json         Omit the raw response
  --keyterm <phrase>    Supply a vocabulary hint (repeatable)
  --json                Print one JSON report to stdout
  --format <list>       Select txt (default), md, srt, vtt. Separate with commas
  --dry-run             Preview uploads, local work and cost without writes
  --force               Replace outputs. Media inputs incur a new request
  --output-dir <dir>    Write transcripts to this directory
  --version             Print the CLI version
  --help, -h            Show usage

Preview: transcribe --dry-run --json call.mp3
Offline: transcribe --format md,srt,vtt call.transcript.raw.json
A forced media transcription can incur charges. Existing exports are preserved unless forced.`;

function report(rows, logFile, seconds, options) {
  const failed = rows.some(row => row.action === 'failed');
  if (options.json) {
    console.log(JSON.stringify({
      ok: !failed, dryRun: Boolean(options.dryRun), results: rows, logFile,
      totalCost: failed ? null : rows.reduce((sum, row) => sum + row.cost, 0),
    }));
    return;
  }
  const table = new Table({ head: ['File', 'Status', 'Minutes', 'Cost', 'Model'] });
  let total = 0;
  let duration = 0;
  for (const row of rows) {
    total += row.cost;
    duration += row.duration;
    table.push([path.basename(row.input), row.action, (row.duration / 60).toFixed(2),
      row.cost == null ? 'unknown' : '$' + row.cost.toFixed(4), row.model ?? '-']);
  }
  console.log(table.toString());
  console.log(`${rows.length} files, ${(duration / 60).toFixed(2)} minutes, $${total.toFixed(4)} estimated, ${seconds.toFixed(1)}s`);
  if (failed) console.error(`Failed requests may incur additional charges.`);
  if (logFile) console.log(`Log: ${logFile}`);
}

async function main(args) {
  if (outputMode(args).help) {
    console.log(outputMode(args).json ? JSON.stringify({ usage }) : usage);
    return;
  }
  loadCliEnv(root);
  const options = parseArgs(args, process.env.TRANSCRIBE_PROVIDER);
  if (options.version) {
    const { version } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    console.log(options.json ? JSON.stringify({ version }) : version);
    return;
  }
  if (!options.filePatterns.length) throw failure('missing_input', 'Please provide at least one file path or pattern', { usage: true });
  if (!options.json) console.log(chalk.blue('TRANSCRIPTION CLI (Vercel AI Gateway)'));
  const jobs = await planJobs(options);
  if (options.dryRun) {
    const rows = [];
    for (const job of jobs) {
      const row = await previewJob(job, options);
      if (!options.json) console.log(`${row.action} ${row.input} => ${row.files.join(', ')}`);
      rows.push(row);
    }
    report(rows, null, 0, options);
    return;
  }
  if (jobs.some(job => job.action === 'transcribe') && !process.env.AI_GATEWAY_API_KEY) {
    throw failure('missing_credentials', 'Missing Vercel AI Gateway API key. Set AI_GATEWAY_API_KEY.');
  }

  const start = Date.now();
  const dir = process.env.TRANSCRIBE_LOG_DIR || path.join(root, 'logs');
  let logFile = path.resolve(dir, `transcribe-${new Date().toISOString().replace(/[:.]/g, '-')}-${process.pid}.log`);
  const rows = [];
  const spinner = options.json ? null : ora();
  for (const job of jobs) {
    spinner?.start(`${job.action}: ${job.input}`);
    let row;
    try {
      row = await runJob(job, options);
    } catch (error) {
      row = failedRow({ input: job.input, files: [], duration: 0, cost: null, warnings: [] }, error);
    }
    if (row.error) {
      spinner?.fail(`${job.input}: ${row.error}`);
      process.exitCode = 1;
    } else {
      spinner?.succeed(`${row.action}: ${row.files.join(', ')}`);
    }
    if (process.env.DEBUG_LOGS !== 'true') delete row.debug;
    if (logFile) {
      try {
        fs.mkdirSync(dir, { recursive: true });
        fs.appendFileSync(logFile, JSON.stringify({ time: new Date(), ...row }) + '\n', { mode: 0o600 });
      } catch (error) {
        logFile = null;
        row.warnings.push(`Cannot write diagnostic log (${error.code}). Set TRANSCRIBE_LOG_DIR to a writable directory.`);
      }
    }
    if (!options.json) {
      for (const message of row.warnings) console.warn(chalk.yellow(`Warning: ${message}`));
      if (row.error && row.files.length) console.log(`Saved: ${row.files.join(', ')}`);
      if (options.speakers && row.action !== 'skip' && row.files.includes(job.text)) {
        console.log(`To assign speaker names, run: assign-speakers "${job.text}"`);
      }
    }
    rows.push(row);
  }
  report(rows, logFile, (Date.now() - start) / 1000, options);
}

main(process.argv.slice(2)).catch(error => {
  const detail = problem(error, true);
  if (outputMode(process.argv.slice(2)).json) {
    console.log(JSON.stringify({ ok: false, ...detail, error: detail.message, results: [], totalCost: null }));
  } else {
    console.error(detail.message);
    for (const item of detail.next) console.error(item.command);
    console.log(usage);
  }
  process.exitCode = 1;
});
