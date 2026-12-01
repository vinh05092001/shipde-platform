import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { makePrivateDir } from './logs.mjs';
import { checkPoolRoot } from './codex-pool-acl.mjs';

export const CODEX_PROFILE = /^codex-[1-5]$/;
export const CODEX_PROFILE_ARGS = ['-c', 'cli_auth_credentials_store=file'];
export const codexPoolRoot = () => path.join(os.homedir(), '.codex-pool');

export function checkCodexProfile(
  profile,
  root = codexPoolRoot(),
  { rootCheck = checkPoolRoot } = {}
) {
  if (!CODEX_PROFILE.test(profile)) return { ok: false, reason: 'invalid Codex profile' };
  const directory = path.join(root, profile);
  // The root may let the Codex sandbox read it; the profile stays operator and SYSTEM only.
  const top = rootCheck(root);
  if (!top.ok) return { ok: false, reason: top.reason };
  const acl = makePrivateDir(directory, { readOnly: true });
  if (!acl.ok) return { ok: false, reason: acl.reason };
  return { ok: true, directory };
}

function nativeLogin(directory, status) {
  const args = [...CODEX_PROFILE_ARGS, 'login', ...(status ? ['status'] : [])];
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (
      /^(OPENAI_(API_KEY|BASE_URL|IDENTITY_TOKEN_FILE)|CODEX_(HOME|API_KEY|ACCESS_TOKEN))$/i.test(
        key
      )
    )
      delete env[key];
  }
  env.CODEX_HOME = directory;
  const opts = { env, encoding: 'utf8', stdio: status ? ['ignore', 'pipe', 'pipe'] : 'inherit' };
  if (status) opts.timeout = 10_000;
  return process.platform === 'win32'
    ? spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/c', 'codex.cmd', ...args], opts)
    : spawnSync('codex', args, opts);
}

function main([command, selection, ...extra]) {
  if (
    extra.length ||
    (command === 'status' && selection !== undefined) ||
    (command === 'login' && !/^(?:[1-5]|all)$/.test(selection ?? '')) ||
    !['status', 'login'].includes(command)
  ) {
    console.error('Usage: node tools/factory/codex-profiles.mjs status | login <1..5|all>');
    return 2;
  }

  const numbers =
    command === 'status' || selection === 'all' ? [1, 2, 3, 4, 5] : [Number(selection)];
  let failed = false;
  for (const n of numbers) {
    const profile = 'codex-' + n;
    const acl = checkCodexProfile(profile);
    if (!acl.ok) {
      console.log(profile + ' BLOCKED_ISOLATION');
      failed = true;
      continue;
    }
    if (command === 'login') {
      console.log('Signing in ' + profile + ' using the native Codex login.');
      if (nativeLogin(acl.directory, false).status !== 0) return 1;
    } else {
      const result = nativeLogin(acl.directory, true);
      const missing = /\bnot logged in\b/i.test(
        (result.stdout ?? '') + '\n' + (result.stderr ?? '')
      );
      const state = result.status === 0 ? 'LOGGED_IN' : missing ? 'NOT_LOGGED_IN' : 'UNKNOWN';
      console.log(profile + ' ' + state);
      if (state === 'UNKNOWN') failed = true;
    }
  }
  return failed ? 1 : 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]))
  process.exitCode = main(process.argv.slice(2));
