import { failure } from './errors.js';
import { configuredKey } from './lib.js';
import { verifyGatewayKey } from './gateway.js';
import { activate, credential, forget, getProfile, prepareProfile, profileNames, savedCredential, saveProfile, validName } from './profiles.js';
import { createGatewayKey, revokeGatewayKey, vercelAccount } from './vercel.js';

function result({ keySource, profile, managed, warning }) {
  const data = { ok: true, status: 'ok', authenticated: true, keySource, profile };
  let message = `Authenticated with Vercel AI Gateway using ${profile ? 'profile ' + profile : 'AI_GATEWAY_API_KEY from ' + keySource}.`;
  if (managed) {
    data.account = managed.account;
    data.team = managed.team;
    message += `\nVercel account: ${data.account}\nBilling team: ${data.team}`;
  }
  if (warning) {
    data.warning = warning;
    message += '\n' + warning;
  }
  return { data, message };
}

async function monthlyBudget({ select, input }, context) {
  const monthlyLimitUsd = await select({
    message: 'Monthly spending limit in USD',
    choices: [
      { name: '$5', value: 5 }, { name: '$10', value: 10 },
      { name: 'Custom', value: 'custom' }, { name: 'No key limit', value: 'unlimited' },
    ],
  }, context);
  if (monthlyLimitUsd !== 'custom') return monthlyLimitUsd;
  const value = await input({
    message: 'Monthly limit in whole dollars',
    validate: text => (/^[1-9]\d*$/.test(text) && Number.isSafeInteger(Number(text))) || 'Enter a whole number of at least 1.',
  }, context);
  return Number(value);
}

async function createProfile(profile, prompts, context) {
  const { signal } = context;
  const { username, teams } = await vercelAccount(signal);
  if (!teams.length) throw failure('no_teams', 'No Vercel teams available. Check your Vercel account.');
  const team = await prompts.select({
    message: `Signed in as ${username}. Which team should pay for transcription?`,
    choices: teams.map(item => ({ name: item.slug, value: item })),
  }, context);
  const monthlyLimitUsd = await monthlyBudget(prompts, context);
  const name = 'transcribe-' + profile.name;
  const budget = monthlyLimitUsd === 'unlimited' ? 'no key limit' : `a $${monthlyLimitUsd} monthly limit`;
  if (!await prompts.confirm({ message: `Create ${name} for ${team.slug} with ${budget}?`, default: false }, context)) {
    throw failure('canceled', 'No key created.');
  }
  const { id, secret } = await createGatewayKey({ teamId: team.id, name, monthlyLimitUsd }, signal);
  const managed = { account: username, team: team.slug, teamId: team.id, id };
  try {
    await saveProfile(profile, secret, managed);
  } catch {
    throw failure('profile_save_failed', `Created ${name} (${id}) on ${team.slug} but could not save it. Revoke it in Vercel before trying again.`);
  }
  try {
    await verifyGatewayKey(secret, signal);
  } catch (error) {
    error.remote = 'created';
    error.message += ` Key saved as ${profile.name} but not activated. Run transcribe auth status --profile ${profile.name} before creating another key.`;
    throw error;
  }
  return managed;
}

async function login(name, config, prompts, context) {
  const { keySource, secret: configured } = configuredKey(config);
  const choices = [
    { name: 'Sign in with Vercel and create a dedicated key', value: 'create' },
    { name: 'Enter a Gateway key privately', value: 'manual' },
  ];
  if (configured?.trim()) {
    choices.splice(1, 0, { name: `Save the configured key from ${keySource}`, value: 'import' });
  }
  if (profileNames().length) choices.push({ name: 'Use a saved profile', value: 'saved' });
  const method = await prompts.select({ message: 'How would you like to sign in?', choices }, context);
  if (method === 'saved') return manage('auth switch', name, keySource, prompts, context);
  const label = name ?? await prompts.input({
    message: 'Profile name', default: 'personal',
    validate: value => validName(value) || 'Use 1 to 63 lowercase letters, numbers, hyphens or underscores.',
  }, context);
  const profile = await prepareProfile(label);
  let managed;
  if (method === 'create') {
    managed = await createProfile(profile, prompts, context);
  } else {
    const secret = method === 'import' ? configured
      : (await prompts.password({ message: 'Gateway API key', mask: '*' }, context)).trim();
    await verifyGatewayKey(secret, context.signal);
    await saveProfile(profile, secret);
  }
  try {
    return await selectProfile(profile, managed, keySource);
  } catch (error) {
    if (managed) error.remote = 'created';
    if (error.reason === 'profile_busy') {
      error.message = `Saved ${label} but another terminal is updating profiles. Run transcribe auth switch --profile ${label} when it finishes.`;
    }
    throw error;
  }
}

async function selectProfile(profile, managed, keySource) {
  await activate(profile);
  const warning = keySource === 'environment'
    ? `AI_GATEWAY_API_KEY takes precedence. Use --profile ${profile.name} to select this key explicitly.`
    : undefined;
  return result({ keySource: 'keyring', profile: profile.name, managed, warning });
}

async function revoke(profile, prompts, context) {
  const { managed } = await savedCredential(profile);
  if (!managed) throw failure('unmanaged_key', 'Only keys created by transcribe can be revoked here. Use auth logout for local removal.');
  const { username, teams } = await vercelAccount(context.signal);
  const team = teams.find(item => item.id === managed.teamId);
  if (!team || username !== managed.account) {
    throw failure('account_mismatch', `Sign in with vercel login as ${managed.account} with access to ${managed.team}.`);
  }
  const answer = await prompts.input({
    message: `Permanently revoke ${managed.id} on ${team.slug} for all clients? Type ${profile.name} to confirm`,
  }, context);
  if (answer !== profile.name) throw failure('canceled', 'Key and profile kept.');
  await revokeGatewayKey(managed, context.signal);
  try {
    await forget(profile);
  } catch (error) {
    if (error.reason === 'profile_changed') {
      throw failure('profile_changed', 'Remote key revoked. A different local profile now uses that name and was left intact.', { remote: 'revoked' });
    }
    if (error.reason !== 'profile_not_found') {
      throw failure('logout_failed', `Remote key revoked. Check the local profile before running transcribe auth logout --profile ${profile.name}.`, { remote: 'revoked' });
    }
  }
  return {
    data: { ok: true, status: 'ok', profile: profile.name, removed: true, revoked: true },
    message: `Revoked ${managed.id} on ${team.slug} and removed the local profile ${profile.name}.`,
  };
}

async function manage(command, name, keySource, prompts, context) {
  if (!name) {
    const names = profileNames();
    if (!names.length) throw failure('profile_not_found', 'No saved profiles. Use transcribe auth login. Environment keys are managed separately.');
    const active = getProfile()?.name;
    name = await prompts.select({
      message: 'Choose a saved profile',
      choices: names.map(value => ({ name: value === active ? value + ' (selected)' : value, value })),
    }, context);
  }
  const profile = getProfile(name);
  if (command === 'auth revoke') return revoke(profile, prompts, context);
  if (command === 'auth switch') {
    const selected = await savedCredential(profile);
    await verifyGatewayKey(selected.secret, context.signal);
    return selectProfile(profile, selected.managed, keySource);
  }
  if (!await prompts.confirm({
    message: `Remove ${name} from this device? Its remote key will remain valid. Use auth revoke first to disable a dedicated key.`, default: false,
  }, context)) throw failure('canceled', 'Profile kept.');
  await forget(profile);
  return {
    data: { ok: true, status: 'ok', profile: name, removed: true, revoked: false },
    message: `Removed ${name} from this device. The Vercel key and external credentials are unchanged.`,
  };
}

export async function authCommand({ command, name }, config, signal) {
  if (command === 'auth status') {
    const selected = await credential(config, name);
    await verifyGatewayKey(selected.secret, signal);
    return result(selected);
  }
  if (!process.stdin.isTTY || !process.stderr.isTTY) {
    throw failure('interactive_required', 'Use an interactive terminal to manage profiles. For automation, set AI_GATEWAY_API_KEY.');
  }
  const prompts = await import('@inquirer/prompts');
  const context = { output: process.stderr, signal };
  try {
    if (command === 'auth login') return await login(name, config, prompts, context);
    return await manage(command, name, config.keySource, prompts, context);
  } catch (error) {
    if (error.name === 'ExitPromptError' || error.name === 'AbortPromptError' || error.reason === 'canceled') {
      if (!signal.aborted) process.exitCode = 130;
      throw failure('canceled', error.reason === 'canceled' ? error.message : 'Canceled.');
    }
    throw error;
  }
}
