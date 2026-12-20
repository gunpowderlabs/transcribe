import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import spawn from 'cross-spawn';

test('npm ships the public CLI without local recordings or configuration', () => {
  const cache = mkdtempSync(join(tmpdir(), 'transcribe-package-'));
  try {
    const result = spawn.sync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts', '--offline', '--cache', cache], {
      encoding: 'utf8',
    });
    expect(result.status).toBe(0);
    const [pkg] = Object.values(JSON.parse(result.stdout));
    expect(pkg.name).toBe('@gunpowderlabs/transcribe');
    expect(pkg.files.map(file => file.path).sort()).toEqual([
      'LICENSE', 'README.md', 'auth.js', 'doctor.js', 'errors.js', 'formats.js', 'gateway.js',
      'help.js', 'jobs.js', 'lib.js', 'media.js', 'package.json', 'profiles.js',
      'skills/transcribe/SKILL.md', 'transcribe.js', 'vercel.js',
    ]);
    if (process.platform !== 'win32') {
      expect(pkg.files.find(file => file.path === 'transcribe.js').mode & 0o111).toBeTruthy();
    }
  } finally {
    rmSync(cache, { recursive: true, force: true });
  }
});
