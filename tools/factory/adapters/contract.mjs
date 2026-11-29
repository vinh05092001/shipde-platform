#!/usr/bin/env node
// Contract test for a writer adapter's CLI, run before a pilot and weekly.
//
// The cheap check (always): the CLI starts inside the job host and reports a
// version, with the same allowlisted environment the runner uses. The live
// check (--live): one tiny prompt that must come back as JSON the adapter's
// usageParser can read. The live check uses quota, so it runs only on request.
// It builds argv exactly as the runner does, for the risk level given with
// --risk, so it checks the same flags a real round would send. With --profile
// codex-N both checks run in that native Codex home, after the same read-only
// ACL proof the runner uses; a bad profile launches nothing and never falls
// back to the default home.
// A failure means the adapter must stay, or go back to, verified: false.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runWithTimeout } from '../proc.mjs';
import { buildEnv } from '../runner.mjs';
import { parseUsage } from '../usage.mjs';
import { makePrivateDir, MAX_LOG_BYTES } from '../logs.mjs';
import { materializeArgs } from '../model-choice.mjs';
import { checkCodexProfile, CODEX_PROFILE_ARGS } from '../codex-profiles.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));

/**
 * @returns {Promise<{ adapter, ok, version, live?: { ok, upstreamModel, tokens }, reasons: string[] }>}
 */
export async function checkAdapter(
  name,
  adapter,
  {
    live = false,
    env = process.env,
    cwd = process.cwd(),
    tiers = {},
    risk,
    profile = null,
    profileRoot,
    run = runWithTimeout,
  } = {}
) {
  const reasons = [];
  let codexHome;
  if (profile !== null) {
    const checked = checkCodexProfile(profile, profileRoot);
    if (!checked.ok)
      return {
        adapter: name,
        ok: false,
        version: null,
        profile,
        reasons: ['profile ' + profile + ': ' + checked.reason],
      };
    codexHome = checked.directory;
  }
  const childEnv = buildEnv(env, adapter.env ?? {}, codexHome);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `contract-${name}-`));
  const acl = makePrivateDir(dir);
  if (!acl.ok)
    return { adapter: name, ok: false, version: null, reasons: [`isolation: ${acl.reason}`] };
  const versionLog = path.join(dir, 'version.log');
  const v = await run(adapter.command, adapter.versionArgs ?? ['--version'], {
    cwd,
    env: childEnv,
    timeoutMs: 60_000,
    logFile: versionLog,
  });
  const versionText = v.stdoutTail?.trim() ?? '';
  if (v.streamDrained !== true || v.stdoutTruncated !== false)
    reasons.push('version check: output not drained');
  if (!v.stoppedVerified) reasons.push('version check: stop not proven');
  if (v.exitCode !== 0)
    reasons.push(`version check: exit ${v.exitCode}${v.error ? ` (${v.error})` : ''}`);
  const version = versionText.split(/\r?\n/).find((l) => /\d+\.\d+/.test(l)) ?? null;
  if (!version) reasons.push('version check: no version number printed');

  const result = { adapter: name, version, reasons, ...(profile !== null ? { profile } : {}) };
  // The same argv the runner sends, including the profile's credential-store flag.
  const built = live
    ? materializeArgs(name, adapter, {
        tiers,
        risk,
        prefix: profile !== null ? CODEX_PROFILE_ARGS : [],
      })
    : null;
  // The live check spends quota; it runs only after the cheap check passed.
  if (live && reasons.length) result.live = { ok: false, skipped: 'version check failed' };
  else if (live && built.error) {
    reasons.push('live check: ' + built.error);
    result.live = { ok: false, skipped: 'argv not built' };
  } else if (live) {
    const liveLog = path.join(dir, 'live.log');
    const r = await run(adapter.command, built.args, {
      cwd,
      env: childEnv,
      timeoutMs: 180_000,
      logFile: liveLog,
      stdoutMaxBytes: adapter.usageParser === 'codex-jsonl' ? MAX_LOG_BYTES : undefined,
      stdinText: 'Reply with the single word: ok\n',
    });
    const usage = parseUsage(r.stdoutTail ?? '', adapter.usageParser, {
      truncated:
        r.streamDrained !== true ||
        r.stdoutTruncated !== false ||
        (adapter.usageParser === 'codex-jsonl' && r.logDroppedBytes > 0),
    });
    const usageOk = !adapter.usageParser || usage.tokens !== 'UNKNOWN';
    if (r.streamDrained !== true) reasons.push('live check: output not drained');
    if (!r.stoppedVerified) reasons.push('live check: stop not proven');
    if (r.exitCode !== 0) reasons.push(`live check: exit ${r.exitCode}`);
    if (adapter.usageParser && usage.tokens === 'UNKNOWN')
      reasons.push(`live check: ${adapter.usageParser} found no usage in the output`);
    result.live = {
      ok: r.exitCode === 0 && r.stoppedVerified && r.streamDrained === true && usageOk,
      requestedModel: built.choice?.model ?? null,
      requestedEffort: built.choice?.effort ?? null,
      upstreamModel: usage.upstreamModel,
      tokens: usage.tokens,
    };
  }
  result.ok = reasons.length === 0;
  return result;
}

async function main(argv) {
  const live = argv.includes('--live');
  const valueOf = (flag) => {
    const at = argv.indexOf(flag);
    return at >= 0 ? { at: at + 1, value: argv[at + 1] } : null;
  };
  const riskArg = valueOf('--risk');
  const profileArg = valueOf('--profile');
  const risk = riskArg?.value;
  const taken = new Set([riskArg?.at, profileArg?.at]);
  const names = argv.filter((a, i) => !a.startsWith('--') && !taken.has(i));
  if (profileArg && (names.length !== 1 || names[0] !== 'codex')) {
    console.error(
      '--profile codex-N applies only to the codex adapter: contract.mjs codex --profile codex-N'
    );
    return 2;
  }
  const read = (file) => JSON.parse(fs.readFileSync(path.join(HERE, '..', file), 'utf8'));
  const adapters = read('adapters.json');
  const tiers = read('model-tiers.json');
  const targets = names.length ? names : Object.keys(adapters);
  let failed = 0;
  for (const name of targets) {
    if (!adapters[name]) {
      console.log(JSON.stringify({ adapter: name, ok: false, reasons: ['not in adapters.json'] }));
      failed += 1;
      continue;
    }
    const r = await checkAdapter(name, adapters[name], {
      live,
      tiers,
      risk,
      profile: profileArg ? (profileArg.value ?? '') : null,
    });
    console.log(JSON.stringify(r));
    if (!r.ok) failed += 1;
  }
  return failed ? 1 : 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
