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
  factoryRound,
  factoryRounds,
  label,
  parseArgs,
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
      usage: {
        input_tokens: 100,
        cached_input_tokens: 90,
        cache_write_input_tokens: 0,
        output_tokens: 5,
      },
    },
  },
  // The same response logged twice counts once.
  {
    type: 'token_usage_record',
    timestamp: TS,
    payload: {
      turn_id: 't1',
      response_id: 'r1',
      usage: {
        input_tokens: 100,
        cached_input_tokens: 90,
        cache_write_input_tokens: 0,
        output_tokens: 5,
      },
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
    tokens: { input: 50, cachedInput: 40, cacheWrite: 0, output: 2, cacheHitPct: 80 },
  });
  // Without an observed upstream model the row names what was requested, not what answered.
  assert.equal(r.model, 'requested:gpt-test');
  assert.deepEqual(r.usage, { input: 50, cachedInput: 40, cacheWrite: 0, output: 2 });
  assert.equal(
    factoryRecord({ at: TS, upstreamModel: 'gpt-real', requestedModel: 'gpt-test', tokens: {} })
      .model,
    'gpt-real'
  );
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
  // One of the two responses has no input count, so the bucket total is unknown.
  assert.equal(by['claude/claude-test'].input, 'UNKNOWN');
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
    // The torn fixture line is the file's last line with no newline: a write in progress.
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stdout, /claude: 1 files, INCOMPLETE \(1 pending last line\)|"inProgress": 1/);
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

test('a response repeated across files counts once per source', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-dup-'));
  const dir = path.join(home, '.codex', 'sessions', '2026', '11', '29');
  fs.mkdirSync(dir, { recursive: true });
  const lines = (turn) =>
    [
      { type: 'turn_context', timestamp: TS, payload: { turn_id: turn, model: 'gpt-test' } },
      {
        type: 'token_usage_record',
        timestamp: TS,
        payload: {
          turn_id: turn,
          response_id: 'shared',
          usage: {
            input_tokens: 13,
            cached_input_tokens: 0,
            cache_write_input_tokens: 0,
            output_tokens: 3,
          },
        },
      },
    ]
      .map((o) => JSON.stringify(o))
      .join('\n');
  // A resumed session copies the earlier response into a second file.
  fs.writeFileSync(path.join(dir, 'a.jsonl'), lines('t1'));
  fs.writeFileSync(path.join(dir, 'b.jsonl'), lines('t2'));
  const claude = path.join(home, '.claude', 'projects', 'p');
  fs.mkdirSync(claude, { recursive: true });
  const usage = {
    input_tokens: 1,
    cache_read_input_tokens: 0,
    cache_creation_input_tokens: 0,
    output_tokens: 1,
  };
  fs.writeFileSync(path.join(claude, 'a.jsonl'), claudeLine('same', usage));
  fs.writeFileSync(path.join(claude, 'b.jsonl'), claudeLine('same', usage));
  const { rows } = await summarize({ sinceDate: '2026-11-01', home });
  const by = Object.fromEntries(rows.map((r) => [r.source, r]));
  assert.equal(by.codex.records, 1);
  assert.equal(by.codex.input, 13);
  assert.equal(by.claude.records, 1);
});

test('an unknown optional count stays unknown in its bucket, an observed zero does not', () => {
  const unknownCached = factoryRecord({
    at: TS,
    adapter: 'codex',
    tokens: { input: 13, cachedInput: 'UNKNOWN', cacheWrite: 0, output: 3 },
  });
  assert.equal(unknownCached.usage.cachedInput, null);
  const totals = createTotals();
  totals.add('2026-11-29', 'factory:codex', 'm', unknownCached.usage);
  totals.add('2026-11-29', 'factory:codex', 'm', {
    input: 5,
    cachedInput: 0,
    cacheWrite: 0,
    output: 1,
  });
  const [row] = totals.rows();
  assert.equal(row.input, 18);
  assert.equal(row.cachedInput, 'UNKNOWN');
  assert.equal(row.cacheWrite, 0);
  // Claude transcripts without cache fields: the total input cannot be known either.
  const r = claudeRecord(
    JSON.parse(claudeLine('x', { input_tokens: 4, output_tokens: 1 })),
    new Set()
  );
  assert.deepEqual(r.usage, { input: null, cachedInput: null, cacheWrite: null, output: 1 });
});

test('a damaged record before the end of a file makes the source incomplete and fails', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-corrupt-'));
  const claude = path.join(home, '.claude', 'projects', 'p');
  fs.mkdirSync(claude, { recursive: true });
  const usage = {
    input_tokens: 1,
    cache_read_input_tokens: 0,
    cache_creation_input_tokens: 0,
    output_tokens: 1,
  };
  fs.writeFileSync(
    path.join(claude, 'a.jsonl'),
    ['{"type":"assistant","usage" torn', claudeLine('ok', usage)].join('\n') + '\n'
  );
  const { sources } = await summarize({ sinceDate: '2026-11-01', home });
  assert.equal(sources.claude.corrupt, 1);
  assert.equal(sources.claude.inProgress, 0);
  const r = spawnSync(process.execPath, [path.join(HERE, 'usage-summary.mjs'), '--days', '366'], {
    env: { ...process.env, USERPROFILE: home, HOME: home },
    cwd: home,
    encoding: 'utf8',
  });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /claude: 1 files, INCOMPLETE \(1 corrupt\)/);
});

test('one record without counts makes every total of its bucket unknown', () => {
  const totals = createTotals();
  totals.add('2026-11-29', 'factory:codex', 'm', {
    input: 13,
    cachedInput: 0,
    cacheWrite: 0,
    output: 3,
  });
  totals.add(
    '2026-11-29',
    'factory:codex',
    'm',
    factoryRecord({ at: TS, tokens: 'UNKNOWN' }).usage
  );
  const [row] = totals.rows();
  assert.equal(row.records, 2);
  assert.equal(row.unknownRecords, 1);
  for (const field of ['input', 'cachedInput', 'cacheWrite', 'output'])
    assert.equal(row[field], 'UNKNOWN', field);
});

test('a line finished by the writer after the read started is pending, not corrupt', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-race-'));
  const claude = path.join(home, '.claude', 'projects', 'p');
  fs.mkdirSync(claude, { recursive: true });
  const file = path.join(claude, 'live.jsonl');
  // The snapshot ends in the middle of a record.
  fs.writeFileSync(file, '{"type":"assistant","usage"');
  const realOpen = fs.openSync;
  let finished = false;
  fs.openSync = (target, ...rest) => {
    // The writer completes the line after the record was read and just before
    // the end-of-file check opens the file.
    if (target === file && !finished) {
      finished = true;
      fs.appendFileSync(file, ':{}}\n');
    }
    return realOpen(target, ...rest);
  };
  try {
    const { sources } = await summarize({ sinceDate: '2026-01-01', home });
    assert.equal(finished, true, 'the end-of-file check ran');
    assert.equal(sources.claude.corrupt, 0);
    assert.equal(sources.claude.inProgress, 1);
  } finally {
    fs.openSync = realOpen;
  }
});

test('per-item rows show what was asked, what answered, tokens, time and outcome', () => {
  const row = factoryRound({
    at: '2026-11-29T23:21:04.414Z',
    id: 'FEAT-CAR-01',
    attempt: 2,
    round: 0,
    adapter: 'codex',
    profile: 'codex-1',
    requestedModel: 'gpt-6.2-astra',
    requestedEffort: 'low',
    upstreamModel: 'UNKNOWN',
    tokens: { input: 156452, cachedInput: 128640, output: 534, cacheHitPct: 82.2 },
    roundWallMs: 322983,
    status: 'ROUND_FAILED',
  });
  assert.deepEqual(row, {
    at: '2026-11-29T23:21:04.414Z',
    workItemId: 'FEAT-CAR-01',
    attempt: 2,
    round: 0,
    adapter: 'codex',
    profile: 'codex-1',
    requestedModel: 'gpt-6.2-astra',
    requestedEffort: 'low',
    upstreamModel: 'UNKNOWN',
    input: 156452,
    cached: 128640,
    uncached: 27812,
    output: 534,
    wallSec: 323,
    status: 'ROUND_FAILED',
  });
  // No receipt, no cached count or unsafe labels: unknown, never zero or raw text.
  const bare = factoryRound({ id: 'FEAT-X-01', tokens: 'UNKNOWN', status: 'C:\secret path' });
  assert.equal(bare.input, 'UNKNOWN');
  assert.equal(bare.uncached, 'UNKNOWN');
  assert.equal(bare.wallSec, 'UNKNOWN');
  assert.equal(bare.status, 'UNKNOWN');
  const noCache = factoryRound({ id: 'FEAT-X-01', tokens: { input: 10, output: 1 } });
  assert.equal(noCache.cached, 'UNKNOWN');
  assert.equal(noCache.uncached, 'UNKNOWN');
  assert.equal(factoryRound({ tokens: {} }), null);
});

test('the per-item CLI reads the named telemetry and prints no raw text', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-items-'));
  const file = path.join(dir, 'telemetry.jsonl');
  fs.writeFileSync(
    file,
    [
      JSON.stringify({
        at: TS,
        id: 'FEAT-A-01',
        round: 0,
        adapter: 'codex',
        tokens: { input: 5, cachedInput: 1, output: 1 },
        status: 'VERIFIED_LOCAL',
        writerError: SECRET,
      }),
      JSON.stringify({
        at: TS,
        id: 'FEAT-A-01',
        round: 1,
        adapter: 'codex',
        tokens: 'UNKNOWN',
        status: 'ROUND_FAILED',
      }),
    ].join('\n') + '\n'
  );
  const { rows, status } = await factoryRounds(file);
  assert.equal(rows.length, 2);
  assert.equal(status.corrupt + status.unreadable + status.inProgress, 0);
  const r = spawnSync(
    process.execPath,
    [path.join(HERE, 'usage-summary.mjs'), '--per-item', '--telemetry', file],
    {
      encoding: 'utf8',
    }
  );
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /FEAT-A-01 .* VERIFIED_LOCAL/);
  assert.ok(!r.stdout.includes(SECRET) && !r.stdout.includes(dir));
  const missing = await factoryRounds(path.join(dir, 'none.jsonl'));
  assert.equal(missing.status.missing, true);
});

test('only the documented options are accepted', () => {
  assert.deepEqual(parseArgs([]), { json: false, perItem: false, days: 7, telemetry: null });
  assert.equal(parseArgs(['--per-item', '--telemetry', 'x.jsonl', '--json']).telemetry, 'x.jsonl');
  for (const argv of [
    ['--days', '0'],
    ['--days'],
    ['--json', '--json'],
    ['--perItem'],
    ['--telemetry', 'x.jsonl'],
    ['--per-item', '--days', '3'],
    ['--per-item', '--telemetry'],
  ])
    assert.ok(parseArgs(argv).error, JSON.stringify(argv));
});

test('every factory telemetry line counts: a torn prefix or a malformed line is never clean', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-torn-'));
  const torn = path.join(dir, 'torn.jsonl');
  // The runner writes "at" before "id": a cut before the id key has no id to match.
  fs.writeFileSync(torn, '{"at":"2026-11-30T02:');
  const pending = await factoryRounds(torn);
  assert.equal(pending.status.inProgress, 1);
  const cli = spawnSync(
    process.execPath,
    [path.join(HERE, 'usage-summary.mjs'), '--per-item', '--telemetry', torn],
    {
      encoding: 'utf8',
    }
  );
  assert.equal(cli.status, 1);
  assert.match(cli.stdout, /INCOMPLETE \(1 pending last line\)/);
  // The default summary reads the same file the same way.
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-torn-home-'));
  const { sources } = await summarize({ sinceDate: '2026-01-01', home, factoryFiles: [torn] });
  assert.equal(sources.factory.inProgress, 1);
  // A complete but malformed line, and a torn prefix followed by more data, are corrupt.
  const bad = path.join(dir, 'bad.jsonl');
  fs.writeFileSync(
    bad,
    [
      '{"at": nope}',
      '{"at":"2026-11-30T02:',
      JSON.stringify({ id: 'FEAT-A-01', tokens: 'UNKNOWN' }),
    ].join('\n') + '\n'
  );
  assert.equal((await factoryRounds(bad)).status.corrupt, 2);
});

test('round timestamps are printed in one canonical form, never as raw text', () => {
  const row = factoryRound({ id: 'FEAT-A-01', at: '11/30/2026\n', tokens: 'UNKNOWN' });
  assert.ok(!row.at.includes('\n'));
  assert.match(row.at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  assert.equal(
    factoryRound({ id: 'FEAT-A-01', at: 'not a date', tokens: 'UNKNOWN' }).at,
    'UNKNOWN'
  );
});
