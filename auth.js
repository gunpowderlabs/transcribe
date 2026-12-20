import { failure } from './errors.js';
import { verifyGatewayKey } from './gateway.js';
import { activate, credential, prepareProfile, saveProfile, validName } from './profiles.js';

function result(keySource, profile) {
  return {
    data: { ok: true, status: 'ok', authenticated: true, keySource, profile },
    message: `Authenticated with Vercel AI Gateway using ${profile ? 'profile ' + profile : 'AI_GATEWAY_API_KEY from ' + keySource}.`,
  };
}

export async function authCommand({ command, name }, keySource, signal) {
  if (command === 'auth status') {
    const selected = await credential(keySource, name);
    await verifyGatewayKey(selected.secret, signal);
    return result(selected.keySource, selected.profile);
  }
  if (!process.stdin.isTTY || !process.stderr.isTTY) {
    throw failure('interactive_required', 'Use an interactive terminal for sign-in. For automation, set AI_GATEWAY_API_KEY.');
  }

  const { select, password, input } = await import('@inquirer/prompts');
  const context = { output: process.stderr, signal };
  try {
    const choices = [{ name: 'Enter a Gateway key privately', value: 'manual' }];
    if (process.env.AI_GATEWAY_API_KEY?.trim()) {
      choices.unshift({ name: `Save the configured key from ${keySource}`, value: 'import' });
    }
    const method = await select({ message: 'How would you like to sign in?', choices }, context);
    const label = name ?? await input({
      message: 'Profile name', default: 'personal',
      validate: value => validName(value) || 'Use 1 to 63 lowercase letters, numbers, hyphens or underscores.',
    }, context);
    const profile = await prepareProfile(label);
    const secret = method === 'import' ? process.env.AI_GATEWAY_API_KEY
      : (await password({ message: 'Gateway API key', mask: '*' }, context)).trim();
    await verifyGatewayKey(secret, signal);
    await saveProfile(profile, secret);
    activate(profile);
    const report = result('keyring', profile.name);
    if (keySource === 'environment') {
      report.data.warning = `AI_GATEWAY_API_KEY takes precedence. Use --profile ${profile.name} to select this key explicitly.`;
      report.message += '\n' + report.data.warning;
    }
    return report;
  } catch (error) {
    if (error.name === 'ExitPromptError' || error.name === 'AbortPromptError') {
      process.exitCode = 130;
      throw failure('canceled', 'Canceled.');
    }
    throw error;
  }
}
