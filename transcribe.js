#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import chalk from 'chalk';
import ora from 'ora';
import Table from 'cli-table3';
import { failedRow, failure, problem } from './errors.js';
import { authHelp, commands, help } from './help.js';
import { doctor } from './doctor.js';
import { authCommand } from './auth.js';
import { credential } from './profiles.js';
import { diagnosticCommand, loadCliEnv, logDirectory, outputMode, parseArgs } from './lib.js';
import { planJobs, prepareOutputs, previewJob, runJob } from './jobs.js';

const root = path.dirname(fileURLToPath(import.meta.url));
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

function price(cost) {
  if (cost == null) return 'unknown';
  return cost > 0 && cost < 0.0001 ? '<$0.0001' : `$${cost.toFixed(4)}`;
}

function showPlan(rows, totalCost) {
  for (const row of rows) {
    let label = row.action === 'skip' ? 'Skip' : 'Render locally';
    if (row.action === 'transcribe') {
      label = row.resumedParts ? `Resume (${row.resumedParts} saved)` : 'Upload';
      label += ` · ${row.uploadSeconds}s remaining · ${price(row.cost)} · ${row.model}`;
    }
    console.log(`${label}\n  Input    ${row.input}`);
    for (const change of row.changes) {
      if (change.file !== row.input) console.log(`  ${change.action.padEnd(8)} ${change.file}`);
    }
    for (const warning of row.warnings) console.error(`Warning: ${warning}`);
  }
  const uploads = rows.filter(row => row.uploadSeconds > 0).length;
  console.log(`\n${rows.length} ${rows.length === 1 ? 'file' : 'files'} · ${uploads} to upload · ${price(totalCost)} estimated`);
  console.log('No files written. No audio uploaded.');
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
  if (options.dryRun && !legacy) return showPlan(rows, totalCost);
  const result = options.dryRun ? console.log : receipt;
  const table = new Table({ head: ['File', 'Status', 'Minutes', 'Cost', 'Model'] });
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
  const mode = outputMode(args);
  const diagnostic = diagnosticCommand(args);
  if (mode.help) {
    const page = diagnostic?.command === 'auth' ? authHelp : commands[diagnostic?.command] ?? help;
    console.log(mode.json ? JSON.stringify(page) : page.usage);
    return;
  }
  const config = loadCliEnv(root);
  if (diagnostic?.command.startsWith('auth ')) {
    const { data, message } = await authCommand(diagnostic, config, signal);
    console.log(mode.json ? JSON.stringify(data) : message);
    return;
  }
  if (diagnostic?.command === 'doctor') {
    const selected = await credential(config, diagnostic.name);
    const report = await doctor(logDirectory(), selected, signal);
    const print = report.ok ? console.log : receipt;
    if (mode.json) print(JSON.stringify(report));
    else for (const check of report.checks) print(`${check.status.toUpperCase()}  ${check.name} · ${check.message}`);
    if (!report.ok) process.exitCode = 1;
    return;
  }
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
    await execute(options, spinner, config);
  } finally {
    spinner?.stop();
  }
}

async function execute(options, spinner, config) {
  const jobs = await planJobs(options);
  signal.throwIfAborted();
  const needsUpload = job => job.audio?.parts.some(part => !part.saved);
  let secret, warning;
  if (!options.dryRun && jobs.some(needsUpload)) {
    ({ secret, warning } = await credential(config, options.profile));
    if (warning && !options.json) console.error('Warning: ' + warning);
    if (!secret?.trim()) throw failure('missing_credentials', 'Missing Vercel AI Gateway API key. Run transcribe auth login or set AI_GATEWAY_API_KEY.');
  }
  prepareOutputs(jobs, options);
  if (options.dryRun) {
    const rows = [];
    for (const job of jobs) {
      const row = previewJob(job, options);
      signal.throwIfAborted();
      rows.push(row);
    }
    spinner?.stop();
    report(rows, null, 0, options);
    return;
  }
  const start = Date.now();
  const dir = logDirectory();
  let logFile = path.resolve(dir, `transcribe-${new Date().toISOString().replace(/[:.]/g, '-')}-${process.pid}.log`);
  const rows = [];
  for (const job of jobs) {
    options.progress?.(`${job.action}: ${job.input}`);
    let row;
    try {
      signal.throwIfAborted();
      row = await runJob(job, options, secret);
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
    if (warning && options.json && needsUpload(job)) row.warnings.unshift(warning);
    if (process.env.DEBUG_LOGS !== 'true') delete row.debug;
    if (logFile) {
      try {
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
        fs.appendFileSync(logFile, JSON.stringify({ time: new Date(), ...row }) + '\n', { mode: 0o600 });
      } catch (error) {
        logFile = null;
        row.warnings.push(`Cannot write diagnostic log (${error.code}). Set TRANSCRIBE_LOG_DIR to a writable directory.`);
      }
    }
    if (!options.json) {
      for (const message of row.warnings) console.warn(chalk.yellow(`Warning: ${message}`));
      if (row.error && row.files.length) receipt(`Saved: ${row.files.join(', ')}`);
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
    if (legacy || error.usage) receipt(help.usage);
  }
  if (!signal.aborted && error.reason !== 'canceled') process.exitCode = error.usage && !legacy ? 2 : 1;
});
