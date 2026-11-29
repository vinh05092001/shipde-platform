#!/usr/bin/env node
// Contract test for a writer adapter's CLI, run before a pilot and weekly.
//
// The cheap check (always): the CLI starts inside the job host and reports a
// version, with the same allowlisted environment the runner uses. The live
// check (--live): one tiny prompt that must come back as JSON the adapter's
// usageParser can read. The live check uses quota, so it runs only on request.
// A failure means the adapter must stay, or go back to, verified: false.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runWithTimeout } from '../proc.mjs';
import { buildEnv } from '../runner.mjs';
import { parseUsage } from '../usage.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));

/**
 * @returns {Promise<{ adapter, ok, version, live?: { ok, upstreamModel, tokens }, reasons: string[] }>}
 */
export async function checkAdapter(
  name,
  adapter,
  { live = false, env = process.env, cwd = process.cwd() } = {}
) {
  const reasons = [];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `contract-${name}-`));
  const versionLog = path.join(dir, 'version.log');
  const v = await runWithTimeout(adapter.command, adapter.versionArgs ?? ['--version'], {
    cwd,
    env: buildEnv(env, adapter.env ?? {}),
    timeoutMs: 60_000,
    logFile: versionLog,
  });
  const versionText = fs.existsSync(versionLog) ? fs.readFileSync(versionLog, 'utf8').trim() : '';
  if (!v.stoppedVerified) reasons.push('version check: stop not proven');
  if (v.exitCode !== 0)
    reasons.push(`version check: exit ${v.exitCode}${v.error ? ` (${v.error})` : ''}`);
  const version = versionText.split(/\r?\n/).find((l) => /\d+\.\d+/.test(l)) ?? null;
  if (!version) reasons.push('version check: no version number printed');

  const result = { adapter: name, version, reasons };
  if (live) {
    const liveLog = path.join(dir, 'live.log');
    const r = await runWithTimeout(adapter.command, adapter.args, {
      cwd,
      env: buildEnv(env, adapter.env ?? {}),
      timeoutMs: 180_000,
      logFile: liveLog,
      stdinText: 'Reply with the single word: ok\n',
    });
    const text = fs.existsSync(liveLog) ? fs.readFileSync(liveLog, 'utf8') : '';
    const usage = parseUsage(text, adapter.usageParser);
    if (!r.stoppedVerified) reasons.push('live check: stop not proven');
    if (r.exitCode !== 0) reasons.push(`live check: exit ${r.exitCode}`);
    if (adapter.usageParser && usage.tokens === 'UNKNOWN')
      reasons.push(`live check: ${adapter.usageParser} found no usage in the output`);
    result.live = {
      ok: r.exitCode === 0 && r.stoppedVerified,
      upstreamModel: usage.upstreamModel,
      tokens: usage.tokens,
    };
  }
  result.ok = reasons.length === 0;
  return result;
}

async function main(argv) {
  const live = argv.includes('--live');
  const names = argv.filter((a) => !a.startsWith('--'));
  const adapters = JSON.parse(fs.readFileSync(path.join(HERE, '..', 'adapters.json'), 'utf8'));
  const targets = names.length ? names : Object.keys(adapters);
  let failed = 0;
  for (const name of targets) {
    if (!adapters[name]) {
      console.log(JSON.stringify({ adapter: name, ok: false, reasons: ['not in adapters.json'] }));
      failed += 1;
      continue;
    }
    const r = await checkAdapter(name, adapters[name], { live });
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
