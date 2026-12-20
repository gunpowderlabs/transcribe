import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { failure } from './errors.js';
import { configuredKey } from './lib.js';

const dir = path.join(os.homedir(), '.config', 'transcribe');
const profiles = path.join(dir, 'profiles');
const active = path.join(dir, 'active');
const service = 'com.gunpowderlabs.transcribe';

export function validName(name) {
  return typeof name === 'string' && /^[a-z0-9][a-z0-9_-]{0,62}$/.test(name);
}

function profilePath(name) {
  if (!validName(name)) throw failure('invalid_profile', 'Use a lowercase profile name with letters, numbers, hyphens or underscores.');
  return path.join(profiles, name + '.json');
}

function read(file) {
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!data || typeof data !== 'object') throw new Error();
    return data;
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw failure('invalid_profile', 'Cannot read saved profiles. Check ~/.config/transcribe.');
  }
}

export function getProfile(name) {
  const selected = name ? null : read(active);
  if (!name && selected === null) return null;
  const label = name || selected.name;
  const record = read(profilePath(label));
  if (!record || (selected && selected.id !== record.id)) {
    throw failure('profile_not_found', 'Saved profile unavailable. Run transcribe auth login or choose another profile.');
  }
  if (!/^[0-9a-f-]{36}$/.test(record.id) || record.name !== label) {
    throw failure('invalid_profile', 'Invalid saved profile. Check ~/.config/transcribe.');
  }
  return { name: label, id: record.id };
}

function publish(file, profile, replace) {
  const temporary = path.join(dir, randomUUID());
  try {
    fs.writeFileSync(temporary, JSON.stringify({ id: profile.id, name: profile.name }), { mode: 0o600, flag: 'wx' });
    if (replace) fs.renameSync(temporary, file);
    else fs.linkSync(temporary, file);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

async function keyring(id, action) {
  try {
    const { Entry } = await import('@napi-rs/keyring');
    return action(new Entry(service, id, { linux: { store: 'secret-service' } }));
  } catch {
    throw failure('keyring_unavailable', 'Unlock the OS credential store or set AI_GATEWAY_API_KEY in your environment.');
  }
}

export async function prepareProfile(name) {
  const file = profilePath(name);
  if (fs.existsSync(file)) throw failure('profile_exists', 'This profile already exists. Choose another name.');
  fs.mkdirSync(profiles, { mode: 0o700, recursive: true });
  const id = randomUUID();
  await keyring(id, entry => {
    entry.setPassword(id);
    if (entry.getPassword() !== id || !entry.deleteCredential()) throw new Error();
  });
  return { id, name };
}

export async function saveProfile(profile, secret, managed) {
  const value = JSON.stringify({ secret, managed });
  await keyring(profile.id, entry => {
    entry.setPassword(value);
    if (entry.getPassword() !== value) throw new Error();
  });
  try {
    publish(profilePath(profile.name), profile, false);
  } catch {
    await keyring(profile.id, entry => entry.deleteCredential());
    throw failure('profile_save_failed', 'Could not save the profile. Check for a duplicate name or directory permissions.');
  }
}

async function changeSelection(profile, change) {
  const { default: lockfile } = await import('proper-lockfile');
  let release;
  try {
    release = lockfile.lockSync(profiles, { stale: 120_000 });
  } catch (error) {
    if (error.code !== 'ELOCKED') throw error;
    throw failure('profile_busy', 'Another terminal is updating profiles. Check transcribe auth status before trying again.');
  }
  try {
    assertCurrent(profile);
    await change();
  } finally {
    release();
  }
}

export function activate(profile) {
  return changeSelection(profile, () => publish(active, profile, true));
}

export async function credential(config, name) {
  const profile = !name && config.keySource === 'environment' ? null : getProfile(name);
  return profile ? savedCredential(profile) : configuredKey(config);
}

export async function savedCredential(profile) {
  const saved = await keyring(profile.id, entry => JSON.parse(entry.getPassword()));
  if (!saved?.secret) throw failure('missing_credentials', 'The saved key is missing from the OS credential store. Run transcribe auth login.');
  return { keySource: 'keyring', secret: saved.secret, profile: profile.name, managed: saved.managed };
}

export function profileNames() {
  if (!fs.existsSync(profiles)) return [];
  return fs.readdirSync(profiles).filter(file => file.endsWith('.json'))
    .map(file => file.slice(0, -5)).filter(validName).sort();
}

function assertCurrent(profile) {
  if (getProfile(profile.name).id !== profile.id) {
    throw failure('profile_changed', 'The profile changed. Check the current profile before trying again.');
  }
}

export function forget(profile) {
  return changeSelection(profile, async () => {
    await keyring(profile.id, entry => entry.deleteCredential());
    assertCurrent(profile);
    if (read(active)?.id === profile.id) fs.unlinkSync(active);
    fs.unlinkSync(profilePath(profile.name));
  });
}
