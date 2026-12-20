#!/usr/bin/env node

import { command, failedRow, failure, problem } from './errors.js';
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

const controller = new AbortController();
const { signal } = controller;
for (const [name, code] of Object.entries({ SIGINT: 130, SIGTERM: 143, SIGHUP: 129 })) {
  process.on(name, () => {
    if (signal.aborted) process.exit(code);
    process.exitCode = code;
    controller.abort(failure('canceled', 'Canceled locally.', { remote: 'none' }));
  });
}

const legacy = process.env.TRANSCRIBE_COMPAT === '1';
const receipt = legacy ? console.log : console.error;

function showRecovery(detail) {
  if (detail.requestId) console.error(`Request ID: ${detail.requestId}`);
  if (detail.retryAfter != null) console.error(`Wait ${detail.retryAfter} seconds before retrying.`);
  for (const item of detail.next) console.error(item.command);
}

function report(rows, logFile, seconds, options) {
  const failed = rows.find(row => row.problem);
  const partial = failed && rows.some(row => !row.problem || row.files.length);
  const totalCost = failed ? null : rows.reduce((sum, row) => sum + row.cost, 0);
  if (options.json) {
    const failure = failed && !partial;
    const write = failure && !legacy ? console.error : console.log;
    write(JSON.stringify({
      ok: !failed, dryRun: Boolean(options.dryRun), results: rows, logFile, totalCost,
      status: partial ? 'partial' : 'ok',
      ...(failure && { ...failed.problem, error: failed.error }),
    }));
    return;
  }
  const result = options.dryRun ? console.log : receipt;
  const table = new Table({ head: ['File', 'Status', 'Minutes', 'Cost', 'Model'] });
  const price = cost => cost == null ? 'unknown' : cost > 0 && cost < 0.0001 ? '<$0.0001' : '$' + cost.toFixed(4);
  let duration = 0;
  for (const row of rows) {
    duration += row.duration;
    const action = row.resumedParts ? `resume (${row.resumedParts} reused)` : row.action;
    table.push([path.basename(row.input), action, (row.duration / 60).toFixed(2), price(row.cost), row.model ?? '-']);
    if (options.dryRun) {
      result(`${action} ${row.input} => ${row.files.join(', ')}`);
      for (const warning of row.warnings) console.error(`Warning: ${warning}`);
    } else if (!legacy && !failed) {
      for (const file of row.files) console.log(file);
    }
  }
  result(table.toString());
  const estimate = totalCost == null ? 'cost unknown' : price(totalCost) + ' estimated';
  result(`${rows.length} ${rows.length === 1 ? 'file' : 'files'}, ${(duration / 60).toFixed(2)} minutes, ${estimate}, ${seconds.toFixed(1)}s`);
  if (failed) console.error('Failed requests may incur additional charges.');
  if (logFile) receipt(`Log: ${logFile}`);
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
  if (legacy && !options.json) console.log(chalk.blue('TRANSCRIPTION CLI (Vercel AI Gateway)'));
  options.signal = signal;
  const spinner = options.json || !process.stderr.isTTY || process.env.CI ? null : ora({ discardStdin: false });
  if (!options.json) {
    options.progress = phase => {
      if (!spinner) console.error(phase);
      else if (spinner.isSpinning) spinner.text = phase;
      else spinner.start(phase);
    };
  }
  try {
    await execute(options, spinner);
  } finally {
    spinner?.stop();
  }
}

async function execute(options, spinner) {
  const jobs = await planJobs(options);
  signal.throwIfAborted();
  if (options.dryRun) {
    const rows = [];
    for (const job of jobs) {
      const row = await previewJob(job, options);
      signal.throwIfAborted();
      rows.push(row);
    }
    spinner?.stop();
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
  for (const job of jobs) {
    options.progress?.(`${job.action}: ${job.input}`);
    let row;
    try {
      signal.throwIfAborted();
      row = await runJob(job, options);
    } catch (error) {
      row = failedRow({ input: job.input, files: [], duration: 0, cost: null, warnings: [] }, signal.reason ?? error);
    }
    spinner?.stop();
    if (row.error) {
      if (!options.json) console.error(`${job.input}: ${row.error}`);
      if (!options.json) showRecovery(row.problem);
      if (!signal.aborted) process.exitCode = 1;
    } else {
      if (!options.json) console.error(`${row.action}: ${row.files.join(', ')}`);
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
      if (row.error && row.files.length) receipt(`Saved: ${row.files.join(', ')}`);
      if (options.speakers && row.action !== 'skip' && row.files.includes(job.text)) {
        receipt(`To assign speaker names, run: ${command(['assign-speakers', job.text]).command}`);
      }
    }
    rows.push(row);
    if (signal.aborted) break;
  }
  report(rows, logFile, (Date.now() - start) / 1000, options);
}

main(process.argv.slice(2)).catch(error => {
  const detail = problem(signal.reason ?? error, true);
  if (outputMode(process.argv.slice(2)).json) {
    receipt(JSON.stringify({ ok: false, ...detail, error: detail.message, results: [], totalCost: null }));
  } else {
    console.error(detail.message);
    showRecovery(detail);
    if (legacy || error.usage) receipt(usage);
  }
  if (!signal.aborted) process.exitCode = error.usage && !legacy ? 2 : 1;
});
