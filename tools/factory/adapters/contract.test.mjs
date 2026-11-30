import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseUsage } from '../usage.mjs';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { checkAdapter, parseArgs } from './contract.mjs';

const FAKE = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'test-fixtures',
  'fake-cli.mjs'
);
const fake = (mode, extra = {}) => ({
  command: process.execPath,
  versionArgs: [FAKE, '--version'],
  args: [FAKE],
  env: { FAKE_CLI_MODE: mode },
  ...extra,
});

test('a CLI that prints a version passes the cheap check', async () => {
  const r = await checkAdapter('fake', fake('ok'));
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.version, 'fake-cli 1.2.3');
});

test('a CLI that cannot report a version fails', async () => {
  const r = await checkAdapter('fake', fake('no-version'));
  assert.equal(r.ok, false);
  assert.ok(r.reasons.some((x) => x.includes('no version number')));
});

test('the live check reads usage with the declared parser, or fails', async () => {
  const good = await checkAdapter('fake', fake('ok', { usageParser: 'json-usage' }), {
    live: true,
  });
  assert.equal(good.ok, true, JSON.stringify(good));
  assert.equal(good.live.upstreamModel, 'fake-model-2');
  const bad = await checkAdapter('fake', fake('no-usage', { usageParser: 'json-usage' }), {
    live: true,
  });
  assert.equal(bad.ok, false);
  assert.ok(bad.reasons.some((x) => x.includes('found no usage')));
});

test('a failed version check skips the requested live call', async () => {
  const r = await checkAdapter('fake', fake('no-version'), { live: true });
  assert.equal(r.ok, false);
  assert.deepEqual(r.live, { ok: false, skipped: 'version check failed' });
});

test('usage requires a complete final record with both main counts', () => {
  const parse = (record, options) => parseUsage(JSON.stringify(record), 'json-usage', options);
  for (const usage of [{}, { input_tokens: 0 }, { input_tokens: 1, output_tokens: -1 }])
    assert.equal(parse({ usage }).tokens, 'UNKNOWN');
  const usage = { input_tokens: 0, output_tokens: 0 };
  assert.equal(parse({ usage }, { truncated: true }).tokens, 'UNKNOWN');
  assert.deepEqual(parse({ usage }).tokens, {
    input: 0,
    output: 0,
    cacheRead: 'UNKNOWN',
    cacheWrite: 'UNKNOWN',
  });
});

test('Codex JSONL accounts separately for cached input and output', () => {
  const jsonl =
    JSON.stringify({ type: 'thread.started' }) +
    '\n' +
    JSON.stringify({
      type: 'turn.completed',
      usage: {
        input_tokens: 1482066,
        cached_input_tokens: 1426816,
        output_tokens: 3356,
      },
    }) +
    '\n';
  assert.deepEqual(parseUsage(jsonl, 'codex-jsonl'), {
    tokens: { input: 1482066, cachedInput: 1426816, output: 3356, cacheHitPct: 96.2721 },
    upstreamModel: 'UNKNOWN',
  });
  assert.equal(parseUsage(jsonl, 'codex-jsonl', { truncated: true }).tokens, 'UNKNOWN');
  assert.equal(parseUsage(jsonl + '[partial', 'codex-jsonl').tokens, 'UNKNOWN');
  assert.equal(parseUsage(jsonl + jsonl, 'codex-jsonl').tokens, 'UNKNOWN');
});

test('Codex JSONL rejects missing and inconsistent usage counters', () => {
  for (const usage of [
    { input_tokens: 10, output_tokens: 2 },
    { input_tokens: 10, cached_input_tokens: 11, output_tokens: 2 },
    { input_tokens: 10, cached_input_tokens: 0, output_tokens: -1 },
  ]) {
    const jsonl = JSON.stringify({ type: 'turn.completed', usage });
    assert.equal(parseUsage(jsonl, 'codex-jsonl').tokens, 'UNKNOWN');
  }
});

test('the live contract keeps complete Codex stdout beyond the diagnostic tail', async () => {
  const result = await checkAdapter('fake', fake('codex-jsonl', { usageParser: 'codex-jsonl' }), {
    live: true,
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(result.live.tokens, { input: 100, cachedInput: 90, output: 3, cacheHitPct: 90 });
});

test('the Codex live contract rejects an otherwise valid receipt when the log was capped', async () => {
  const result = await checkAdapter(
    'fake',
    fake('codex-jsonl-overflow', { usageParser: 'codex-jsonl' }),
    { live: true }
  );
  assert.equal(result.ok, false);
  assert.equal(result.live.tokens, 'UNKNOWN');
});

const real = (file) =>
  JSON.parse(
    fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', file), 'utf8')
  );

test('the live check sends the real adapter argv with the risk level model, never a placeholder', async () => {
  const adapters = real('adapters.json');
  const tiers = real('model-tiers.json');
  for (const [name, mode] of [
    ['claude', 'ok'],
    ['codex', 'codex-jsonl'],
  ]) {
    // The real argv shape, run by the fake CLI instead of the real one: no quota is used.
    const shaped = fake(mode, {
      args: [FAKE, ...adapters[name].args],
      usageParser: adapters[name].usageParser,
    });
    const r = await checkAdapter(name, shaped, { live: true, tiers, risk: 'L2' });
    assert.equal(r.ok, true, name + ' ' + JSON.stringify(r));
    assert.equal(r.live.requestedModel, tiers.adapters[name].risks.L2.model);
    assert.equal(r.live.requestedEffort, tiers.adapters[name].risks.L2.effort);
    if (name === 'claude') assert.equal(r.live.upstreamModel, tiers.adapters.claude.risks.L2.model);

    const noRisk = await checkAdapter(name, shaped, { live: true, tiers });
    assert.equal(noRisk.ok, false);
    assert.deepEqual(noRisk.live, { ok: false, skipped: 'argv not built' });
    assert.match(noRisk.reasons.join(' '), /unknown risk level/);
  }
});

test(
  'a named Codex profile runs both checks in that home and never falls back to the default',
  { skip: process.platform !== 'win32' },
  async () => {
    const { makePrivateDir } = await import('../logs.mjs');
    const os = await import('node:os');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'contract-pool-'));
    for (const target of [root, path.join(root, 'codex-2')])
      assert.equal(makePrivateDir(target).ok, true);
    const echo = fake('echo-home', { usageParser: 'json-usage' });
    const { runWithTimeout } = await import('../proc.mjs');
    const { CODEX_PROFILE_ARGS } = await import('../codex-profiles.mjs');
    const prefixed = [];
    // The fixture is Node, not the native Codex executable: check and strip the profile prefix.
    const run = (command, args, options) => {
      prefixed.push(args[0] === CODEX_PROFILE_ARGS[0]);
      if (args[0] === CODEX_PROFILE_ARGS[0]) {
        assert.deepEqual(args.slice(0, 2), CODEX_PROFILE_ARGS);
        args = args.slice(2);
      }
      return runWithTimeout(command, args, options);
    };
    const env = { ...process.env, CODEX_HOME: path.join(root, 'default-home-must-not-be-used') };
    const r = await checkAdapter('codex', echo, {
      live: true,
      profile: 'codex-2',
      profileRoot: root,
      env,
      run,
    });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.profile, 'codex-2');
    // The fake reports the home it ran in; the shim recorded the credential-store prefix.
    assert.equal(r.live.upstreamModel, 'home-codex-2');
    // Without a profile the runner's environment rules apply: no inherited CODEX_HOME.
    const plain = await checkAdapter('codex', echo, { live: true, env, run });
    assert.equal(plain.live.upstreamModel, 'home-none');
    // An unknown, missing or unproven profile launches nothing at all.
    for (const profile of ['codex-9', '', 'codex-3']) {
      const bad = await checkAdapter('codex', echo, {
        live: true,
        profile,
        profileRoot: root,
        env,
        run,
      });
      assert.equal(bad.ok, false, profile);
      assert.equal(bad.version, null);
      assert.equal(bad.live, undefined);
      assert.match(bad.reasons[0], /^profile /);
    }
    // Version and live for the profile, then version and live without one; the bad profiles launched nothing.
    assert.deepEqual(prefixed, [false, true, false, false]);
  }
);

test('a malformed or misplaced option is refused before any CLI starts', async () => {
  const contract = path.join(path.dirname(fileURLToPath(import.meta.url)), 'contract.mjs');
  for (const argv of [
    ['codex', '--live', '--risk', 'L1', '--profile=codex-1'],
    ['codex', '--live', '--prolife', 'codex-1'],
    ['codex', '--live', '--live'],
    ['codex', '--profile'],
    ['codex', '--profile', '--live'],
    ['claude', '--profile', 'codex-1'],
    ['codex', 'claude', '--profile', 'codex-1'],
  ]) {
    assert.ok(parseArgs(argv).error, JSON.stringify(argv));
    // The real CLI exits 2 before reading adapters, so nothing can launch.
    const r = spawnSync(process.execPath, [contract, ...argv], { encoding: 'utf8' });
    assert.equal(r.status, 2, JSON.stringify(argv) + ' ' + r.stderr);
    assert.equal(r.stdout, '');
  }
  assert.deepEqual(parseArgs(['codex', '--profile', 'codex-1', '--live', '--risk', 'L1']), {
    live: true,
    risk: 'L1',
    profile: 'codex-1',
    names: ['codex'],
  });
  // The exported check refuses a profile for another adapter, launching nothing.
  let launches = 0;
  const r = await checkAdapter('claude', fake('ok'), {
    live: true,
    profile: 'codex-1',
    run: () => {
      launches += 1;
    },
  });
  assert.equal(r.ok, false);
  assert.match(r.reasons[0], /only the codex adapter/);
  assert.equal(launches, 0);
});

test('an adapter run through its own launcher is reported, not run as a CLI', () => {
  const contract = path.join(path.dirname(fileURLToPath(import.meta.url)), 'contract.mjs');
  const r = spawnSync(process.execPath, [contract, 'agy'], { encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.deepEqual(JSON.parse(r.stdout.trim()).reasons, [
    'launcher agy-pool has no CLI contract check',
  ]);
});
