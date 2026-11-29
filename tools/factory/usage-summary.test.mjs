import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  claudeRecord,
  codexRecord,
  createTotals,
  factoryRecord,
  label,
  summarize,
} from './usage-summary.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SECRET = 'canary-prompt-text-must-not-print';
const TS = '2026-11-29T05:00:00.000Z';

const claudeLine = (id, usage, extra = {}) =>
  JSON.stringify({
    type: 'assistant',
    timestamp: TS,
    cwd: 'C:/private/' + SECRET,
    message: { id, model: 'claude-test', content: [{ type: 'text', text: SECRET }], usage },
    ...extra,
  });
const codexLines = [
  { type: 'session_meta', timestamp: TS, payload: { cwd: SECRET, creator_account_id: SECRET } },
  { type: 'turn_context', timestamp: TS, payload: { turn_id: 't1', model: 'gpt-test' } },
  {
    type: 'token_usage_record',
    timestamp: TS,
    payload: {
      turn_id: 't1',
      response_id: 'r1',
      usage: { input_tokens: 100, cached_input_tokens: 90, output_tokens: 5 },
    },
  },
  // The same response logged twice counts once.
  {
    type: 'token_usage_record',
    timestamp: TS,
    payload: {
      turn_id: 't1',
      response_id: 'r1',
      usage: { input_tokens: 100, cached_input_tokens: 90, output_tokens: 5 },
    },
  },
  { type: 'response_item', timestamp: TS, payload: { type: 'message', content: SECRET } },
].map((o) => JSON.stringify(o));

function makeHome() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-home-'));
  const claude = path.join(home, '.claude', 'projects', 'C--private-' + SECRET);
  fs.mkdirSync(claude, { recursive: true });
  fs.writeFileSync(
    path.join(claude, 's.jsonl'),
    [
      claudeLine('m1', {
        input_tokens: 10,
        cache_read_input_tokens: 1000,
        cache_creation_input_tokens: 50,
        output_tokens: 7,
      }),
      claudeLine('m1', {
        input_tokens: 10,
        cache_read_input_tokens: 1000,
        cache_creation_input_tokens: 50,
        output_tokens: 7,
      }),
      claudeLine('m2', { output_tokens: 3 }),
      '{"type":"assistant","usage" torn line',
    ].join('\n')
  );
  for (const dir of [
    path.join(home, '.codex', 'sessions', '2026', '11', '29'),
    path.join(home, '.codex-pool', 'codex-2', 'sessions', '2026', '11', '29'),
  ]) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'rollout.jsonl'), codexLines.join('\n'));
  }
  return home;
}

test('Claude responses count once per message id, cache reads included in input', () => {
  const seen = new Set();
  const usage = {
    input_tokens: 10,
    cache_read_input_tokens: 1000,
    cache_creation_input_tokens: 50,
    output_tokens: 7,
  };
  const first = claudeRecord(JSON.parse(claudeLine('m1', usage)), seen);
  assert.deepEqual(first.usage, { input: 1060, cachedInput: 1000, cacheWrite: 50, output: 7 });
  assert.equal(claudeRecord(JSON.parse(claudeLine('m1', usage)), seen), null);
  assert.equal(claudeRecord(JSON.parse(claudeLine('m3', { output_tokens: 1 })), seen).usage, null);
});

test('Codex usage takes the model from its turn and rejects impossible counts', () => {
  const state = { models: new Map(), seen: new Set() };
  for (const l of codexLines.slice(0, 2)) codexRecord(JSON.parse(l), state);
  const r = codexRecord(JSON.parse(codexLines[2]), state);
  assert.equal(r.model, 'gpt-test');
  assert.deepEqual(r.usage, { input: 100, cachedInput: 90, cacheWrite: 0, output: 5 });
  assert.equal(codexRecord(JSON.parse(codexLines[3]), state), null);
  const bad = {
    type: 'token_usage_record',
    payload: {
      response_id: 'r9',
      usage: { input_tokens: 1, cached_input_tokens: 5, output_tokens: 1 },
    },
  };
  assert.equal(codexRecord(bad, state).usage, null);
});

test('factory rounds without a receipt stay unknown', () => {
  assert.equal(factoryRecord({ at: TS, tokens: 'UNKNOWN', adapter: 'codex' }).usage, null);
  const r = factoryRecord({
    at: TS,
    adapter: 'codex',
    requestedModel: 'gpt-test',
    upstreamModel: 'UNKNOWN',
    tokens: { input: 50, cachedInput: 40, output: 2, cacheHitPct: 80 },
  });
  assert.equal(r.model, 'gpt-test');
  assert.deepEqual(r.usage, { input: 50, cachedInput: 40, cacheWrite: 0, output: 2 });
  // Missing or impossible counts are unknown, never zero.
  for (const tokens of [
    {},
    { input: 5 },
    { output: 1 },
    { input: 1, output: 1, cachedInput: 9 },
    { input: -1, output: 1 },
  ])
    assert.equal(factoryRecord({ at: TS, tokens }).usage, null, JSON.stringify(tokens));
});

test('a bucket with only unknown records shows unknown counts, and labels are plain identifiers', () => {
  const totals = createTotals();
  totals.add('2026-11-29', 'codex', 'gpt-test', null);
  const [row] = totals.rows();
  assert.equal(row.unknownRecords, 1);
  assert.equal(row.input, 'UNKNOWN');
  assert.equal(row.output, 'UNKNOWN');
  assert.equal(label('gpt-6.2-astra'), 'gpt-6.2-astra');
  for (const bad of ['', 'x'.repeat(65), 'C:\\Users\\me', 'a b', '\u001b[31m', 42, null])
    assert.equal(label(bad), 'UNKNOWN', JSON.stringify(bad));
});

test('the summary groups by date, source and model and labels Codex homes', async () => {
  const home = makeHome();
  const { rows, sources } = await summarize({ sinceDate: '2026-11-01', home });
  const by = Object.fromEntries(rows.map((r) => [r.source + '/' + r.model, r]));
  assert.deepEqual(Object.keys(by).sort(), [
    'claude/claude-test',
    'codex-2/gpt-test',
    'codex/gpt-test',
  ]);
  assert.equal(by['claude/claude-test'].records, 2);
  assert.equal(by['claude/claude-test'].unknownRecords, 1);
  assert.equal(by['claude/claude-test'].input, 1060);
  assert.equal(by['codex/gpt-test'].records, 1);
  assert.equal(by['codex-2/gpt-test'].cachedInput, 90);
  assert.deepEqual((await summarize({ sinceDate: '2026-12-01', home })).rows, []);
  // Each source reports what was collected; a missing home is "no data", not an error.
  assert.equal(sources.claude.files, 1);
  assert.equal(sources['codex-3'].missing, true);
  assert.equal(sources['codex-3'].unreadable, 0);
});

test('the CLI prints counts and labels only, never content, paths or account ids', () => {
  const home = makeHome();
  const env = { ...process.env, USERPROFILE: home, HOME: home };
  for (const args of [[], ['--json']]) {
    const r = spawnSync(
      process.execPath,
      [path.join(HERE, 'usage-summary.mjs'), '--days', '366', ...args],
      {
        env,
        cwd: home,
        encoding: 'utf8',
      }
    );
    assert.equal(r.status, 0, r.stderr);
    assert.ok(!r.stdout.includes(SECRET) && !r.stderr.includes(SECRET), 'canary printed');
    assert.ok(!r.stdout.includes(home), 'home path printed');
    assert.match(r.stdout, /claude-test/);
    assert.match(r.stdout, /do not add them together/);
  }
  const bad = spawnSync(process.execPath, [path.join(HERE, 'usage-summary.mjs'), '--days', '0'], {
    encoding: 'utf8',
  });
  assert.equal(bad.status, 2);
});
