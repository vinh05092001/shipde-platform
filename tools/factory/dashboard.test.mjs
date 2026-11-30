import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  clipStyled,
  collectDashboard,
  frameUpdate,
  readinessProbes,
  renderDashboard,
} from './dashboard.mjs';

const script = fileURLToPath(new URL('./dashboard.mjs', import.meta.url));
const quotaWriter = fileURLToPath(new URL('./statusline-quota-writer.mjs', import.meta.url));
const now = new Date(2026, 10, 30, 2, 0, 0).getTime();
const hour = 3_600_000;
const iso = (hours) => new Date(now + hours * hour).toISOString();
const tokens = { input: 100, cachedInput: 80, output: 8 };

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-dash-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const write = (file, content) => {
    const target = path.join(root, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
  };
  return { root, write };
}

test('accounts attribute exact local-day and rolling windows, deduping responses', async (t) => {
  const { root, write } = fixture(t);
  const row = (time, id, turn = 'regular') =>
    JSON.stringify({
      type: 'token_usage_record',
      timestamp: iso(time),
      payload: {
        response_id: id,
        turn_id: turn,
        usage: { input_tokens: 100, cached_input_tokens: 80, output_tokens: 8 },
      },
    });
  write(
    '.codex-pool/codex-1/sessions/test.jsonl',
    [
      ...['regular', 'latest', 'future'].map((turn) =>
        JSON.stringify({ type: 'turn_context', payload: { turn_id: turn, model: 'gpt-' + turn } })
      ),
      row(-168, 'week-boundary'),
      row(-169, 'too-old'),
      row(-1, 'today', 'latest'),
      row(-6, 'old'),
      row(-5, 'boundary'),
      row(-1, 'today'),
      row(-1, 'today'),
      row(1, 'future', 'future'),
    ].join('\n') + '\n'
  );
  const data = await collectDashboard({ repoRoot: root, home: root, now });
  const account = data.accounts.find((r) => r.id === 'codex-1');
  assert.deepEqual(account.rolling, { input: 200, cachedInput: 160, output: 16 });
  assert.deepEqual(account.today, tokens);
  assert.deepEqual(account.week, { input: 400, cachedInput: 320, output: 32 });
  assert.equal(account.model, 'gpt-latest');
  assert.match(renderDashboard(data, 1), /codex-1.*gpt-latest.*400\/320\/80\/32/);
  assert.equal(data.accounts.find((r) => r.id === 'agy01').rolling, undefined);
  const withProbes = await collectDashboard({
    repoRoot: root,
    home: root,
    now,
    probes: Promise.resolve({ 'codex-1': 'LOGGED_IN' }),
  });
  assert.equal(withProbes.accounts.find((row) => row.id === 'codex-1').status, 'LOGGED_IN');
  const large = { input: 1_861_104_285, cachedInput: 1_844_566_656, output: 1_568_091 };
  Object.assign(account, { rolling: large, today: large, week: large });
  const narrow = renderDashboard(data, 1, { width: 169 });
  assert.match(narrow, /codex-1.*gpt-latest.*1\.861B/);
  assert.match(narrow, /rounded for display/);
  assert.ok(narrow.split('\n').every((line) => line.length <= 169));
});

test('Claude usage combines home, checkout and configured logs without counting copies', async (t) => {
  const { root, write } = fixture(t);
  const row = (id, input) =>
    JSON.stringify({
      type: 'assistant',
      timestamp: iso(-1),
      message: {
        id,
        model: 'claude-test',
        usage: {
          input_tokens: input,
          cache_read_input_tokens: 0,
          cache_creation_input_tokens: 0,
          output_tokens: 2,
        },
      },
    });
  write('home/.claude/projects/history/a.jsonl', row('duplicate', 10));
  write('checkout/.claude/projects/project/b.jsonl', row('local', 20));
  write('config/projects/configured/c.jsonl', [row('duplicate', 10), row('new', 30)].join('\n'));
  const data = await collectDashboard({
    repoRoot: path.join(root, 'checkout'),
    home: path.join(root, 'home'),
    claudeConfigDir: path.join(root, 'config'),
    now,
  });
  const claude = data.accounts.find((entry) => entry.id === 'claude');
  assert.equal(claude.rolling.input, 60);
  assert.equal(claude.today.input, 60);
  assert.equal(claude.rolling.output, 6);
});

test('items sum distinct rounds across attempts and prefer a matching checkpoint', async (t) => {
  const { root, write } = fixture(t);
  const row = {
    id: 'FEAT-TEST-01',
    at: iso(-1),
    adapter: 'codex',
    profile: 'codex-2',
    upstreamModel: 'gpt-test',
    requestedEffort: 'low',
    runId: 'run-1',
    attempt: 1,
    round: 0,
    roundWallMs: 2000,
    status: 'BLOCKED_REPAIR',
    gateOk: false,
    tokens,
    writerError: '\u001b[31mprivate-canary',
  };
  const terminal = {
    ...row,
    at: iso(0),
    runId: 'run-2',
    attempt: 2,
    tokens: { ...tokens, cachedInput: 'UNKNOWN' },
    gateOk: false,
    status: 'BLOCKED_QUOTA',
  };
  write('.factory/telemetry.jsonl', [row, row, terminal].map(JSON.stringify).join('\n') + '\n');
  write(
    '.factory/items/FEAT-TEST-01/checkpoint.json',
    JSON.stringify({
      id: row.id,
      runId: terminal.runId,
      status: 'BLOCKED_QUOTA',
      retryAt: iso(1),
    })
  );
  const data = await collectDashboard({ repoRoot: root, home: root, now });
  assert.deepEqual(data.items[0].usage, { input: 200, cachedInput: null, output: 16 });
  assert.equal(data.items[0].rounds, 2);
  assert.equal(data.items[0].wallMs, 4000);
  assert.equal(data.accounts.find((r) => r.id === 'codex-2').retryAt, iso(1));
  assert.match(renderDashboard(data, 3), /FEAT-TEST-01.*2 failed rounds/);
  assert.doesNotMatch(renderDashboard(data, 2), /private-canary|\u001b/);
});

test('an incomplete telemetry line prevents partial totals being presented as complete', async (t) => {
  const { root, write } = fixture(t);
  write('.factory/telemetry.jsonl', '{"at":"2026-11-30T02:');
  const data = await collectDashboard({ repoRoot: root, home: root, now });
  assert.equal(data.incomplete, true);
  assert.match(renderDashboard(data, 2), /INCOMPLETE/);
});

test('non-interactive execution renders one plain-text tab without probing credentials', (t) => {
  const { root } = fixture(t);
  const result = spawnSync(process.execPath, [script, '--once', '--tab', '2'], {
    cwd: root,
    encoding: 'utf8',
    timeout: 5000,
  });
  assert.equal(result.status, 0);
  assert.match(result.stdout, /Work items/);
  assert.doesNotMatch(result.stdout, /\u001b/);
});

test('a checkpoint can report a blocked item before any telemetry is written', async (t) => {
  const { root, write } = fixture(t);
  write(
    '.factory/items/FEAT-TEST-02/checkpoint.json',
    JSON.stringify({ id: 'FEAT-TEST-02', status: 'BLOCKED_DECISION' })
  );
  const data = await collectDashboard({ repoRoot: root, home: root, now });
  assert.equal(data.items[0].route, 'UNKNOWN');
  assert.equal(data.items[0].rounds, 0);
  assert.match(renderDashboard(data, 3), /FEAT-TEST-02.*BLOCKED_DECISION/);
});

test('account windows distinguish clean no activity from unavailable counts and align columns', async (t) => {
  const { root, write } = fixture(t);
  const usagePath = (id) => '.codex-pool/' + id + '/sessions/rows.jsonl';
  write(
    usagePath('codex-1'),
    JSON.stringify({
      type: 'token_usage_record',
      timestamp: iso(-6),
      payload: {
        response_id: 'old',
        usage: { input_tokens: 100, cached_input_tokens: 80, output_tokens: 8 },
      },
    }) + '\n'
  );
  write(usagePath('codex-2'), '{"type":"token_usage_record"');
  write(
    usagePath('codex-3'),
    JSON.stringify({
      type: 'token_usage_record',
      timestamp: iso(-1),
      payload: {
        response_id: 'zero',
        usage: { input_tokens: 0, cached_input_tokens: 0, output_tokens: 0 },
      },
    }) + '\n'
  );
  const data = await collectDashboard({
    repoRoot: root,
    home: root,
    now,
    probes: { 'codex-1': 'LOGGED_IN', 'codex-4': 'COOLDOWN', 'codex-5': 'BLOCKED_ISOLATION' },
  });
  const output = renderDashboard(data, 1);
  const cells = (id) =>
    output
      .split('\n')
      .find((line) => line.startsWith(id))
      .split('|')
      .map((cell) => cell.trim());
  assert.deepEqual(cells('codex-1').slice(3, 6), ['-', '-', '-']);
  assert.deepEqual(cells('codex-2').slice(3), ['-', '-', '-', '-', 'PARTIAL (1 pending)']);
  assert.deepEqual(cells('codex-3').slice(3, 6), ['-', '0/0/0/0', '0/0/0/0']);
  assert.deepEqual(cells('codex-4').slice(3, 6), ['UNKNOWN', '-', '-']);
  assert.deepEqual(cells('codex-5').slice(3, 6), ['-', '-', '-']);
  assert.deepEqual(cells('agy01').slice(3, 6), ['-', '-', '-']);
  assert.equal(cells('agy08')[1], 'COORDINATOR');
  const separators = (line) => Array.from(line.matchAll(/\|/g), (match) => match.index);
  const lines = output
    .split('Provider quota used')[0]
    .split('\n')
    .filter((line) => /^(Account\s|codex|claude|agy0)/.test(line));
  for (const line of lines) assert.deepEqual(separators(line), separators(lines[0]));
});

test('the account view shows all ten AGY accounts, and only their own check makes a worker READY', async (t) => {
  const { root } = fixture(t);
  const data = await collectDashboard({
    repoRoot: root,
    home: root,
    now,
    probes: {
      ...readinessProbes(
        [
          'agy01 READY (ACL only)',
          'agy08 READY (ACL only)',
          'agy10 BLOCKED_ISOLATION unexpected entry',
        ].join('\r\n')
      ),
      'task:agy01': 'TASK_READY',
      'task:agy08': 'TASK_READY',
      'task:agy09': 'TASK_RUNNING',
      'task:agy10': 'TASK_READY',
    },
  });
  const rows = data.accounts.filter(({ id }) => id.startsWith('agy'));
  assert.deepEqual(
    rows.map(({ id }) => id),
    Array.from({ length: 10 }, (_, i) => 'agy' + String(i + 1).padStart(2, '0'))
  );
  assert.equal(rows[0].status, 'READY');
  // agy09 has a running task but no check result, so it is not READY.
  assert.deepEqual(
    rows.slice(-3).map(({ status, task }) => [status, task]),
    [
      ['COORDINATOR', 'TASK_READY'],
      ['-', 'TASK_RUNNING'],
      ['BLOCKED_ISOLATION', 'TASK_READY'],
    ]
  );
  assert.match(renderDashboard(data, 1), /agy10.*TASK_READY/);
  assert.deepEqual(readinessProbes('agy08 READY\nagy09 READY\nagy11 READY'), { agy09: 'READY' });
});

test('refresh redraws only changed lines and clears rows removed from the viewport', () => {
  const old = ['one', 'two', 'three'];
  assert.equal(frameUpdate(old, old), '');
  assert.equal(frameUpdate(old, ['one', 'updated']), '\x1b[2;1H\x1b[2Kupdated\x1b[3;1H\x1b[2K');
});

test('account quotas use the latest provider receipt per window and mark expired samples stale', async (t) => {
  const { root, write } = fixture(t);
  const at = (hours) => Math.floor((now + hours * hour) / 1_000);
  const limit = (window_minutes, used_percent, resets_at) => ({
    window_minutes,
    used_percent,
    resets_at,
  });
  const row = (time, primary, secondary, limit_id = 'codex') =>
    JSON.stringify({
      type: 'event_msg',
      timestamp: iso(time),
      payload: { type: 'token_count', rate_limits: { limit_id, primary, secondary } },
    });
  write(
    '.codex/sessions/limits.jsonl',
    [
      row(-0.25, limit(300, 42, at(4)), limit(10080, 12, at(40))),
      row(-0.5, limit(300, 13, at(3)), limit(10080, 10, at(40))),
      row(-0.1, limit(300, 99, at(4)), null, 'different-quota'),
      row(0.1, limit(300, 99, at(4)), null),
      row(0, limit(60, 80, at(1)), limit(10080, 101, at(40))),
    ].join('\n') + '\n'
  );
  write('.codex-pool/codex-1/sessions/limits.jsonl', row(-2, limit(300, 19, at(-1)), null) + '\n');
  write(
    '.factory-cache/claude-rate-limits.json',
    JSON.stringify({
      five_hour: { used_percentage: 0, resets_at: at(4) },
      seven_day: { used_percentage: '12', resets_at: at(40) },
    })
  );
  const data = await collectDashboard({ repoRoot: root, home: root, now });
  const output = renderDashboard(data, 1, { width: 169 });
  assert.match(output, /codex-main\s+\| 42% @ .*\| 12% @/);
  assert.match(output, /codex-1\s+\| STALE\s+\| -/);
  assert.match(output, /claude\s+\| 0% @ .*\| -/);
  assert.match(output, /codex-2\s+\| -\s+\| -/);
  assert.ok(output.split('\n').every((line) => line.length <= 169));
});

test('normalized status-line receipts keep AGY account and window quota separate', async (t) => {
  const { root, write } = fixture(t);
  const seconds = now / 1000;
  const receipt = (id, fields) =>
    write('.factory-cache/quota-snapshots/' + id + '.json', JSON.stringify(fields));
  receipt('agy01', {
    updatedAt: seconds - 60,
    fiveHourUsedPct: 37.5,
    fiveHourResetAt: seconds + 3600,
    weeklyUsedPct: 81,
    weeklyResetAt: seconds - 5,
  });
  receipt('agy02', {
    updatedAt: seconds + 60,
    fiveHourUsedPct: 100,
    fiveHourResetAt: seconds + 3600,
  });
  receipt('agy08', {
    updatedAt: seconds,
    weeklyUsedPct: 0,
    weeklyResetAt: seconds + 3600,
  });
  receipt('claude', {
    updatedAt: seconds,
    fiveHourUsedPct: 12,
    fiveHourResetAt: seconds + 3600,
  });
  fs.mkdirSync(path.join(root, '.factory-cache/quota-snapshots/agy04.json'));
  const output = renderDashboard(await collectDashboard({ repoRoot: root, home: root, now }), 1);
  assert.match(output, /agy01\s+\| 37\.5% @ .*\| STALE/);
  assert.match(output, /agy02\s+\| -\s+\| -/);
  assert.match(output, /agy04\s+\| UNKNOWN\s+\| UNKNOWN/);
  assert.match(output, /agy08\s+\| -\s+\| 0% @/);
  assert.match(output, /claude\s+\| 12% @ .*\| -/);
});

test('interactive ANSI styling frames every tab and colors individual cells', async (t) => {
  const { root, write } = fixture(t);
  const seconds = now / 1000;
  write(
    '.factory-cache/quota-snapshots/agy01.json',
    JSON.stringify({
      updatedAt: seconds,
      fiveHourUsedPct: 42,
      fiveHourResetAt: seconds + 3600,
    })
  );
  write(
    '.factory/items/FEAT-TEST-02/checkpoint.json',
    JSON.stringify({
      id: 'FEAT-TEST-02',
      status: 'BLOCKED_DECISION',
      updatedAt: iso(-1),
    })
  );
  const data = await collectDashboard({
    repoRoot: root,
    home: root,
    now,
    probes: { 'codex-main': 'LOGGED_IN', 'codex-1': 'COOLDOWN' },
  });
  for (const tab of [1, 2, 3]) {
    const output = renderDashboard(data, tab, { color: true, width: 169 });
    assert.match(output, /╭─+╮/);
    assert.match(output, /╰─+╯/);
    assert.match(output, new RegExp('\\x1b\\[7m ' + tab + ' '));
  }
  const accounts = renderDashboard(data, 1, { color: true });
  assert.match(accounts, /\x1b\[32mLOGGED_IN/);
  assert.match(accounts, /\x1b\[33mCOOLDOWN/);
  assert.match(accounts, /\x1b\[90m-/);
  assert.match(accounts, /█{3}░{5} 42%/);
  assert.match(renderDashboard(data, 2, { color: true }), /\x1b\[31mBLOCKED_DECISION/);
  assert.match(renderDashboard(data, 3, { color: true }), /\x1b\[31mBLOCKED_DECISION/);
  assert.doesNotMatch(renderDashboard(data, 1), /[╭█\x1b]/);
  assert.equal(
    clipStyled('xx\x1b[32mgreen\x1b[0m \x1b[31mred\x1b[0mxx', 4, 6),
    '\x1b[32meen\x1b[0m \x1b[31mre\x1b[0m'
  );
});

test('Claude retains observed usage alongside a count of bad log rows', async (t) => {
  const { root, write } = fixture(t);
  write(
    '.claude/projects/test/claude.jsonl',
    [
      '{"usage":broken}',
      JSON.stringify({
        type: 'assistant',
        timestamp: iso(-1),
        message: {
          id: 'claude-complete',
          model: 'claude-test',
          usage: {
            input_tokens: 10,
            cache_read_input_tokens: 80,
            cache_creation_input_tokens: 10,
            output_tokens: 8,
          },
        },
      }),
    ].join('\n') + '\n'
  );
  const data = await collectDashboard({
    repoRoot: root,
    home: root,
    now,
    probes: { claude: 'LOGGED_IN' },
  });
  assert.match(renderDashboard(data, 1), /claude.*100\/80\/20\/8.*PARTIAL \(1 bad\)/);
  assert.match(renderDashboard(data, 1, { color: true, width: 115 }), /\x1b\[33mPARTIAL \(1 bad\)/);
});

test('status-line writers publish only validated percentages and resets for the named account', async (t) => {
  const { root } = fixture(t);
  const reset = Math.floor(Date.now() / 1000) + 3600;
  const snapshots = path.join(root, '.factory-cache', 'quota-snapshots');
  const run = (args, payload) =>
    spawnSync(process.execPath, [quotaWriter, ...args], {
      env: { ...process.env, HOME: root, USERPROFILE: root },
      input: JSON.stringify(payload),
      encoding: 'utf8',
    });
  const read = (id) => JSON.parse(fs.readFileSync(path.join(snapshots, id + '.json'), 'utf8'));
  const payload = {
    session_id: 'receipt-canary-must-not-leak',
    rate_limits: {
      five_hour: { used_percentage: 0, resets_at: reset },
      seven_day: { used_percentage: 83.4, resets_at: reset },
    },
  };
  const first = run(['claude'], payload);
  assert.equal(first.status, 0, first.stderr);
  const claude = read('claude');
  assert.deepEqual(claude, {
    updatedAt: claude.updatedAt,
    fiveHourUsedPct: 0,
    fiveHourResetAt: reset,
    weeklyUsedPct: 83.4,
    weeklyResetAt: reset,
  });
  assert.ok(Number.isSafeInteger(claude.updatedAt));
  const bucket = { remaining_fraction: 0.9378, reset_time: new Date(reset * 1000).toISOString() };
  const agy = run(['agy01'], { quota: { 'gemini-weekly': bucket, 'unknown-five-hour': bucket } });
  assert.equal(agy.status, 0, agy.stderr);
  assert.equal(read('agy01').weeklyUsedPct, 6.22);
  assert.equal(read('agy01').fiveHourUsedPct, undefined);
  assert.equal(
    run(['agy08', 'configured-5h', '-'], {
      quota: { 'configured-5h': { ...bucket, remaining_fraction: 0.25 } },
    }).status,
    0
  );
  assert.equal(read('agy08').fiveHourUsedPct, 75);
  assert.equal(run(['agy10'], { quota: { 'gemini-weekly': bucket } }).status, 0);
  assert.equal(read('agy10').weeklyUsedPct, 6.22);
  assert.equal(run(['agy11'], payload).status, 1);
  assert.equal(
    run(['agy01', 'other', 'gemini-weekly'], {
      quota: {
        'gemini-weekly': { ...bucket, disabled: true },
        other: { ...bucket, remaining_fraction: -1 },
      },
    }).status,
    0
  );
  assert.equal(read('agy01').weeklyUsedPct, 6.22);
  assert.equal(run(['../outside'], payload).status, 1);
  assert.equal(
    run(['claude'], {
      ...payload,
      rate_limits: { five_hour: { used_percentage: 10, resets_at: reset } },
    }).status,
    0
  );
  assert.equal(read('claude').fiveHourUsedPct, 10);
  assert.deepEqual(fs.readdirSync(snapshots).sort(), [
    'agy01.json',
    'agy08.json',
    'agy10.json',
    'claude.json',
  ]);
});

test('the interactive account table fits a 115-column terminal with quota and token windows', () => {
  const usage = { input: 1_861_104_285, cachedInput: 1_844_566_656, output: 1_568_091 };
  const resetMs = new Date(2026, 10, 30, 9, 15).getTime();
  const snapshot = (usedPercent) => ({ usedPercent, resetMs });
  const data = {
    now,
    accounts: [
      {
        id: 'codex-main',
        status: 'BLOCKED_ISOLATION',
        model: 'claude-opus-5-5-extended-description',
        rolling: usage,
        today: usage,
        week: usage,
        quota: { fiveHour: snapshot(34), sevenDay: snapshot(85) },
      },
      {
        id: 'claude',
        status: 'LOGGED_IN',
        quota: { fiveHour: snapshot(86), sevenDay: snapshot(100) },
      },
    ],
  };
  const ansi = renderDashboard(data, 1, { color: true, width: 115 });
  const plain = ansi.replace(/\x1b\[[0-9]+m/g, '');
  assert.equal((plain.match(/╭/g) ?? []).length, 1);
  assert.ok(plain.split('\n').every((line) => line.length <= 115));
  assert.match(plain, /Account.*Status.*5h %.*7d %.*5h tokens.*Today.*7d tokens/);
  assert.match(ansi, /\x1b\[32m███░░░░░ 34%/);
  assert.match(ansi, /\x1b\[33m███████░ 85%/);
  assert.match(ansi, /\x1b\[31m███████░ 86%/);
  assert.match(plain, /30\/11 09:15/);
  assert.match(plain, /codex-main/);
  assert.match(plain, /1\.9B\/1\.8B/);
});
