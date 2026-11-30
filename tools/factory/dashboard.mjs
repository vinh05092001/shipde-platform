import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { AGY_USERS } from './adapters/agy-pool.mjs';
import { factoryRecord, label, localDate, summarize } from './usage-summary.mjs';
import { WORK_ITEM_ID } from './workitem.mjs';

const accounts = [
  'codex-main',
  ...Array.from({ length: 5 }, (_, i) => 'codex-' + (i + 1)),
  'claude',
  ...AGY_USERS,
];
const fields = ['input', 'cachedInput', 'output'];
const count = (n) => Number.isSafeInteger(n) && n >= 0;
const unknown = 'UNKNOWN';
const run = promisify(execFile);
const tool = (file) => fileURLToPath(new URL(file, import.meta.url));

function combine(sum, usage) {
  return Object.fromEntries(
    fields.map((field) => {
      const value = usage?.[field];
      const total = (sum?.[field] ?? 0) + value;
      return [
        field,
        (sum === undefined || count(sum[field])) && count(value) && count(total) ? total : null,
      ];
    })
  );
}

function route(row) {
  if (row.profile) return accounts.includes(row.profile) ? row.profile : unknown;
  return row.adapter === 'codex' ? 'codex-main' : row.adapter === 'claude' ? 'claude' : unknown;
}

function statusOf(row) {
  const status =
    row.status ??
    (row.gateOk === true ? 'ROUND_VERIFIED' : row.gateOk === false ? 'VERIFY_FAILED' : null);
  return typeof status === 'string' && /^[A-Z][A-Z0-9_]{0,39}$/.test(status) ? status : unknown;
}

async function factorySnapshot(repoRoot, now) {
  const root = path.join(repoRoot, '.factory');
  const rounds = new Map();
  const checkpoints = new Map();
  let incomplete = false;
  try {
    const input = fs.createReadStream(path.join(root, 'telemetry.jsonl'));
    const lines = readline.createInterface({ input, crlfDelay: Infinity });
    for await (const line of lines) {
      if (!line.trim()) continue;
      try {
        const row = JSON.parse(line);
        if (
          typeof row?.id !== 'string' ||
          !WORK_ITEM_ID.test(row.id) ||
          typeof row.runId !== 'string' ||
          row.runId.length > 64 ||
          !count(row.round) ||
          !count(row.attempt) ||
          !Number.isFinite(Date.parse(row.at))
        ) {
          incomplete = true;
          continue;
        }
        if (Date.parse(row.at) <= now) {
          const key = JSON.stringify([row.id, row.runId, row.attempt, row.round]);
          const receipt = factoryRecord(row);
          const slim = {
            id: row.id,
            runId: row.runId,
            at: Date.parse(row.at),
            route: route(row),
            model: label(receipt?.model),
            effort: label(row.requestedEffort),
            usage: receipt?.usage,
            wallMs: row.roundWallMs,
            status: statusOf(row),
            failed: row.gateOk === false,
          };
          if (!rounds.has(key) || rounds.get(key).at <= slim.at) rounds.set(key, slim);
        }
      } catch {
        incomplete = true;
      }
    }
  } catch (error) {
    incomplete ||= error.code !== 'ENOENT';
  }
  try {
    for (const entry of await fs.promises.readdir(path.join(root, 'items'), {
      withFileTypes: true,
    })) {
      if (!entry.isDirectory() || !WORK_ITEM_ID.test(entry.name)) continue;
      try {
        const checkpoint = JSON.parse(
          await fs.promises.readFile(
            path.join(root, 'items', entry.name, 'checkpoint.json'),
            'utf8'
          )
        );
        if (checkpoint?.id === entry.name) checkpoints.set(entry.name, checkpoint);
        else incomplete = true;
      } catch (error) {
        incomplete ||= error.code !== 'ENOENT';
      }
    }
  } catch (error) {
    incomplete ||= error.code !== 'ENOENT';
  }
  return { rounds: [...rounds.values()].sort((a, b) => a.at - b.at), checkpoints, incomplete };
}

export async function collectDashboard({
  repoRoot = process.cwd(),
  home = os.homedir(),
  now = Date.now(),
  includeUsage = true,
  probes = {},
} = {}) {
  const { rounds, checkpoints, incomplete } = await factorySnapshot(repoRoot, now);
  const midnight = new Date(now).setHours(0, 0, 0, 0);
  const start = now - 5 * 60 * 60 * 1000;
  const rows = Object.fromEntries(
    accounts.map((id) => [id, { id, status: probes[id] ?? unknown, retryAt: unknown }])
  );
  const add = (id, at, usage) => {
    const row = rows[id];
    if (at <= now && at >= start) row.rolling = combine(row.rolling, usage);
    if (at <= now && at >= midnight) row.today = combine(row.today, usage);
  };
  const byItem = new Map();
  const latestByRoute = new Map();
  for (const row of rounds) {
    const item = byItem.get(row.id);
    byItem.set(row.id, {
      ...row,
      usage: combine(item?.usage, row.usage),
      wallMs:
        count(row.wallMs) && (!item || count(item.wallMs))
          ? (item?.wallMs ?? 0) + row.wallMs
          : null,
      rounds: (item?.rounds ?? 0) + 1,
      failed:
        (item?.failed ?? 0) +
        Number(row.failed || row.status.startsWith('BLOCKED') || row.status === 'VERIFY_FAILED'),
    });
    if (rows[row.route]) latestByRoute.set(row.route, row);
    if (includeUsage && AGY_USERS.includes(row.route)) add(row.route, row.at, row.usage);
  }
  for (const [id, checkpoint] of checkpoints) {
    const item = byItem.get(id);
    const checkpointAt = Date.parse(checkpoint.updatedAt);
    if (!item || item.runId === checkpoint.runId || checkpointAt >= item.at) {
      byItem.set(id, {
        id,
        rounds: 0,
        ...item,
        at: Math.max(item?.at ?? 0, checkpointAt || 0),
        status: statusOf(checkpoint),
        route:
          (accounts.includes(checkpoint.writerProfile) ? checkpoint.writerProfile : null) ??
          (item && item.runId === checkpoint.runId ? item.route : route(checkpoint)),
      });
    }
  }
  for (const [id, row] of Object.entries(rows)) {
    const latest = latestByRoute.get(id);
    const checkpoint = latest && checkpoints.get(latest.id);
    const matching = checkpoint?.runId === latest?.runId ? checkpoint : null;
    const status = matching ? statusOf(matching) : latest?.status;
    if (quotaBlock(status)) {
      const retry = Date.parse(matching?.retryAt);
      if (!Number.isFinite(retry) || retry > now) row.status = status;
      if (Number.isFinite(retry)) row.retryAt = new Date(retry).toISOString();
    }
  }
  let coverage = {};
  if (includeUsage) {
    const { sources } = await summarize({
      home,
      sinceDate: localDate(new Date(Math.min(midnight, start)).toISOString()),
      onRecord: (source, timestamp, usage) =>
        add(source === 'codex' ? 'codex-main' : source, Date.parse(timestamp), usage),
    });
    coverage = sources;
  }
  for (const row of Object.values(rows)) {
    const source = coverage[row.id === 'codex-main' ? 'codex' : row.id];
    row.incomplete = Boolean(
      source?.unreadable ||
      source?.corrupt ||
      source?.inProgress ||
      (AGY_USERS.includes(row.id) && incomplete)
    );
    if (row.incomplete || (!source && !row.rolling)) row.rolling = combine(undefined, null);
    if (row.incomplete || (!source && !row.today)) row.today = combine(undefined, null);
  }
  const items = [...byItem.values()].sort((a, b) => b.at - a.at);
  if (incomplete)
    for (const item of items) {
      item.usage = null;
      item.wallMs = null;
    }
  return { accounts: Object.values(rows), items, incomplete };
}

const fmt = (n) => (count(n) ? n.toLocaleString('en-US') : unknown);
function usageText(u) {
  const values = [
    u?.input,
    u?.cachedInput,
    u && count(u.input) && count(u.cachedInput) ? u.input - u.cachedInput : null,
    u?.output,
  ];
  return values.some(count) ? values.map(fmt).join('/') : unknown;
}
const cachePct = (u) =>
  u?.input > 0 && count(u.cachedInput)
    ? ((100 * u.cachedInput) / u.input).toFixed(1) + '%'
    : unknown;

const quotaBlock = (status) => status === 'BLOCKED_QUOTA' || status === 'COOLDOWN';
const retryText = (row) => (quotaBlock(row.status) ? (row.retryAt ?? unknown) : '-');
const windowText = (row, usage) => (row.incomplete ? unknown : usage ? usageText(usage) : '-');

function tableRows(rows) {
  const widths = rows[0].map((_, column) =>
    rows.reduce((max, row) => Math.max(max, row[column].length), 0)
  );
  return rows.map((row) =>
    row
      .map((cell, i) => cell.padEnd(widths[i]))
      .join(' | ')
      .trimEnd()
  );
}

export function renderDashboard(data, tab, { color = false } = {}) {
  const paint = (str, code) => (color ? '\x1b[' + code + 'm' + str + '\x1b[0m' : str);
  const headings = ['Accounts and limits', 'Work items', 'Alerts'];
  const lines = [
    'AI Factory | ' + headings[tab - 1],
    '1 Accounts   2 Work items   3 Alerts   r Refresh   q Quit',
    '',
  ];
  if (data.incomplete)
    lines.push(paint('INCOMPLETE Factory telemetry. Item totals are UNKNOWN.', 33));
  if (tab === 1) {
    const columns = ['Account', 'Status', 'Retry (UTC)', '5h I/C/U/O', 'Today I/C/U/O'];
    const showCoverage = data.accounts.some((row) => row.incomplete);
    if (showCoverage) columns.push('Coverage');
    const rows = data.accounts.map((row) => [
      row.id,
      row.status,
      retryText(row),
      windowText(row, row.rolling),
      windowText(row, row.today),
      ...(showCoverage ? [row.incomplete ? 'INCOMPLETE' : ''] : []),
    ]);
    lines.push(...tableRows([columns, ...rows]));
    lines.push(
      '',
      'Local usage receipts. Provider quota remaining: UNKNOWN. AGY READY checks directory ACL only.'
    );
  } else if (tab === 2) {
    const columns = [
      'Item',
      'AI/Profile',
      'Latest model / effort',
      'I/C/U/O',
      'Cache',
      'Round time',
      'Rounds',
      'Status',
    ];
    const rows = data.items.map((row) => [
      row.id,
      row.route ?? unknown,
      (row.model ?? unknown) + ' / ' + (row.effort ?? unknown),
      usageText(row.usage),
      cachePct(row.usage),
      count(row.wallMs) ? (row.wallMs / 1000).toFixed(1) + 's' : unknown,
      String(row.rounds),
      row.status,
    ]);
    lines.push(...tableRows([columns, ...rows]));
    if (!data.items.length) lines.push('No local work item receipts.');
  } else {
    const alerts = [];
    for (const item of data.items) {
      if (item.status.startsWith('BLOCKED') || item.failed > 1)
        alerts.push({
          cells: [item.id, item.status, item.failed > 1 ? item.failed + ' failed rounds' : ''],
          color: 31,
        });
    }
    for (const account of data.accounts) {
      if (quotaBlock(account.status) || account.status === 'BLOCKED_ISOLATION')
        alerts.push({
          cells: [account.id, account.status, 'Retry ' + retryText(account)],
          color: 33,
        });
    }
    if (alerts.length) {
      const [header, ...rows] = tableRows([
        ['Item / account', 'Status', 'Detail'],
        ...alerts.map((alert) => alert.cells),
      ]);
      lines.push(header, ...rows.map((row, i) => paint(row, alerts[i].color)));
    } else {
      lines.push('No alerts in local receipts.');
    }
  }
  return lines.join('\n');
}

async function probeAccounts(signal) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !/^(OPENAI|CODEX|ANTHROPIC|CLAUDE)_/i.test(key))
  );
  const mainEnv = { ...env, CODEX_HOME: path.join(os.homedir(), '.codex') };
  async function output(command, args, environment = env) {
    const opts = {
      env: environment,
      timeout: 30_000,
      signal,
      maxBuffer: 64 * 1024,
      windowsHide: true,
    };
    try {
      return await run(command, args, opts);
    } catch (error) {
      return typeof error.code === 'number' ? error : {};
    }
  }
  const native = (command, args, environment) =>
    process.platform === 'win32'
      ? output(
          path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'cmd.exe'),
          ['/d', '/c', command + '.cmd', ...args],
          environment
        )
      : output(command, args, environment);
  const [pool, agy, codex, claude] = await Promise.all([
    output(process.execPath, [tool('./codex-profiles.mjs'), 'status']),
    output(process.execPath, [tool('./adapters/agy-pool.mjs')]),
    native('codex', ['login', 'status'], mainEnv),
    native('claude', ['auth', 'status', '--json']),
  ]);
  const probes = {};
  for (const line of ((pool.stdout ?? '') + '\n' + (agy.stdout ?? '')).split(/\r?\n/)) {
    const match =
      /^(codex-[1-5]|agy0[1-7]) (LOGGED_IN|NOT_LOGGED_IN|READY|BLOCKED_ISOLATION)(?:\s|$)/.exec(
        line
      );
    if (match) probes[match[1]] = match[2];
  }
  const login = (codex.stdout ?? '') + '\n' + (codex.stderr ?? '');
  if (/^Logged in\b/m.test(login)) probes['codex-main'] = 'LOGGED_IN';
  if (/^Not logged in\b/m.test(login)) probes['codex-main'] = 'NOT_LOGGED_IN';
  try {
    const { loggedIn } = JSON.parse(claude.stdout);
    if (typeof loggedIn === 'boolean') probes.claude = loggedIn ? 'LOGGED_IN' : 'NOT_LOGGED_IN';
  } catch {
    // Unknown CLI output provides no login proof.
  }
  return probes;
}

async function main(args) {
  let values;
  try {
    ({ values } = parseArgs({
      args,
      options: { once: { type: 'boolean' }, tab: { type: 'string' } },
    }));
    if (values.tab !== undefined && !/^[123]$/.test(values.tab)) throw new Error('invalid tab');
  } catch {
    console.error('Usage: factory:dash [--once] [--tab 1|2|3]');
    return 2;
  }
  let tab = Number(values.tab ?? 1);
  if (values.once || !process.stdout.isTTY || !process.stdin.isTTY) {
    const probes = tab === 2 ? {} : await probeAccounts();
    console.log(renderDashboard(await collectDashboard({ probes, includeUsage: tab === 1 }), tab));
    return 0;
  }
  const input = process.stdin;
  const output = process.stdout;
  const originalRaw = input.isRaw;
  let data;
  let probes = {};
  let probeAt = 0;
  let busy = false;
  let probing = false;
  const controller = new AbortController();
  let stopped = false;
  let offset = 0;
  let column = 0;
  const draw = () => {
    if (stopped) return;
    const lines = data
      ? renderDashboard(data, tab, { color: tab === 3 }).split('\n')
      : ['Reading receipts...'];
    const height = Math.max(1, (output.rows || 24) - 4);
    offset = Math.min(offset, Math.max(0, lines.length - 3 - height));
    const width = Math.max(1, (output.columns || 80) - 1);
    const clip = (line, start) => {
      const plain = line.replace(/\x1b\[[0-9]+m/g, '');
      const color = /^\x1b\[([0-9]+)m/.exec(line)?.[0];
      const sliced = plain.slice(start, start + width);
      return color ? color + sliced + '\x1b[0m' : sliced;
    };
    column = Math.min(
      column,
      lines.slice(3).reduce((max, line) => Math.max(max, line.length - width), 0)
    );
    const visible = [
      ...lines.slice(0, 3).map((line) => clip(line, 0)),
      ...lines.slice(3 + offset, 3 + offset + height).map((line) => clip(line, column)),
    ];
    output.write(
      '\x1b[H\x1b[2J' + visible.join('\n') + '\n' + '  j/k Up/down   h/l Left/right'.slice(0, width)
    );
  };
  const refresh = async () => {
    if (busy || stopped) return;
    if (!probing && Date.now() - probeAt >= 60_000) {
      probing = true;
      probeAccounts(controller.signal)
        .then((result) => {
          probes = result;
        })
        .catch(() => {
          probes = {};
        })
        .finally(() => {
          probeAt = Date.now();
          probing = false;
          void refresh();
        });
    }
    busy = true;
    try {
      data = await collectDashboard({ probes, includeUsage: tab === 1 });
      draw();
    } catch {
      if (!stopped) output.write('\x1b[H\x1b[2JUnable to read receipts. r Refresh   q Quit');
    } finally {
      busy = false;
    }
  };
  return new Promise((resolve) => {
    const leave = () => {
      stopped = true;
      controller.abort();
      clearInterval(timer);
      input.off('data', key);
      output.off('resize', draw);
      process.off('SIGINT', leave);
      process.off('SIGTERM', leave);
      input.setRawMode(originalRaw);
      input.pause();
      output.write('\x1b[?25h\n');
      resolve(0);
    };
    const key = (bytes) => {
      for (const ch of bytes.toString()) {
        if (ch === 'q' || ch === '\x03') return leave();
        if ('123'.includes(ch)) {
          tab = Number(ch);
          offset = 0;
          column = 0;
          draw();
          void refresh();
        } else if (ch === 'r') {
          probeAt = 0;
          void refresh();
        } else if (ch === 'h' || ch === 'l') {
          column = Math.max(0, column + (ch === 'l' ? 16 : -16));
          draw();
        } else if (ch === 'j' || ch === 'k') {
          offset = Math.max(0, offset + (ch === 'j' ? 1 : -1));
          draw();
        }
      }
    };
    input.setRawMode(true);
    input.on('data', key);
    output.on('resize', draw);
    process.once('SIGINT', leave);
    process.once('SIGTERM', leave);
    const timer = setInterval(refresh, 5000);
    output.write('\x1b[?25l');
    draw();
    void refresh();
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]))
  process.exitCode = await main(process.argv.slice(2));
