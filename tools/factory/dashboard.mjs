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

const agyAccounts = [...AGY_USERS, 'agy08', 'agy09', 'agy10'];
const accounts = [
  'codex-main',
  ...Array.from({ length: 5 }, (_, i) => 'codex-' + (i + 1)),
  'claude',
  ...agyAccounts,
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
            observedModel: label(row.upstreamModel),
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

function quotaWindow(resetSeconds, usedPercent) {
  const resetMs = resetSeconds * 1_000;
  if (
    !Number.isFinite(usedPercent) ||
    usedPercent < 0 ||
    usedPercent > 100 ||
    !Number.isSafeInteger(resetSeconds) ||
    resetMs <= 0 ||
    resetMs > 8.64e15
  )
    return undefined;
  return { usedPercent, resetMs };
}

async function quotaReceipt(filePath) {
  try {
    const file = await fs.promises.open(filePath);
    try {
      const buffer = Buffer.alloc(4_097);
      const { bytesRead } = await file.read(buffer);
      if (bytesRead > 4_096) return null;
      return JSON.parse(buffer.toString('utf8', 0, bytesRead));
    } finally {
      await file.close();
    }
  } catch (error) {
    return error.code === 'ENOENT' ? undefined : null;
  }
}

async function statusLineQuota(home, account, now) {
  const cache = path.join(home, '.factory-cache');
  const receipt = await quotaReceipt(path.join(cache, 'quota-snapshots', account + '.json'));
  if (
    Number.isSafeInteger(receipt?.updatedAt) &&
    receipt.updatedAt > 0 &&
    receipt.updatedAt * 1_000 <= now
  ) {
    return {
      fiveHour: quotaWindow(receipt.fiveHourResetAt, receipt.fiveHourUsedPct),
      sevenDay: quotaWindow(receipt.weeklyResetAt, receipt.weeklyUsedPct),
    };
  }
  if (account !== 'claude' || receipt !== undefined) return { unreadable: receipt === null };
  const legacy = await quotaReceipt(path.join(cache, 'claude-rate-limits.json'));
  return {
    unreadable: legacy === null,
    fiveHour: quotaWindow(legacy?.five_hour?.resets_at, legacy?.five_hour?.used_percentage),
    sevenDay: quotaWindow(legacy?.seven_day?.resets_at, legacy?.seven_day?.used_percentage),
  };
}

function recordCodexQuota(row, at, limits, now) {
  if (!Number.isFinite(at) || at > now || limits?.limit_id !== 'codex') return;
  for (const [key, minutes] of [
    ['fiveHour', 300],
    ['sevenDay', 10_080],
  ]) {
    const candidate = [limits.primary, limits.secondary].find(
      (window) => window?.window_minutes === minutes
    );
    const parsed = quotaWindow(candidate?.resets_at, candidate?.used_percent);
    if (parsed && at >= (row.quota?.[key]?.at ?? -Infinity)) {
      row.quota ??= {};
      row.quota[key] = { ...parsed, at };
    }
  }
}

const localReset = new Intl.DateTimeFormat('sv-SE', {
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

function quotaText(window, now, bar = false, unreadable = false) {
  if (!window) return unreadable ? unknown : '-';
  if (window.resetMs <= now) return 'STALE';
  if (!bar) return window.usedPercent + '% @ ' + localReset.format(window.resetMs);
  const filled = Math.round((window.usedPercent / 100) * 8);
  const percentage = Number(window.usedPercent.toFixed(1));
  return '█'.repeat(filled) + '░'.repeat(8 - filled) + ' ' + percentage + '%';
}
export async function collectDashboard({
  repoRoot = process.cwd(),
  home = os.homedir(),
  claudeConfigDir,
  now = Date.now(),
  includeUsage = true,
  probes = {},
} = {}) {
  const { rounds, checkpoints, incomplete } = await factorySnapshot(repoRoot, now);
  const midnight = new Date(now).setHours(0, 0, 0, 0);
  const hour = 60 * 60 * 1000;
  const start = now - 5 * hour;
  const weekStart = now - 7 * 24 * hour;
  const rows = Object.fromEntries(
    accounts.map((id) => [id, { id, status: unknown, retryAt: unknown }])
  );
  const latestModel = new Map();
  const add = (id, at, usage, model) => {
    if (!Number.isFinite(at) || at > now) return;
    const row = rows[id];
    if (at >= start) row.rolling = combine(row.rolling, usage);
    if (at >= midnight) row.today = combine(row.today, usage);
    if (at >= weekStart) row.week = combine(row.week, usage);
    const observed = label(model);
    if (observed !== unknown && at >= (latestModel.get(id) ?? -Infinity)) {
      latestModel.set(id, at);
      row.model = observed;
    }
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
    if (includeUsage && agyAccounts.includes(row.route))
      add(row.route, row.at, row.usage, row.observedModel);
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
      repoRoot,
      claudeConfigDir,
      sinceDate: localDate(new Date(weekStart).toISOString()),
      onRecord: (source, timestamp, usage, model) =>
        add(source === 'codex' ? 'codex-main' : source, Date.parse(timestamp), usage, model),
      onCodexQuota: (source, timestamp, limits) =>
        recordCodexQuota(
          rows[source === 'codex' ? 'codex-main' : source],
          Date.parse(timestamp),
          limits,
          now
        ),
    });
    coverage = sources;
    await Promise.all(
      ['claude', ...agyAccounts].map(async (account) => {
        rows[account].quota = await statusLineQuota(home, account, now);
      })
    );
  }
  const statuses = await probes;
  for (const row of Object.values(rows)) {
    if (row.id === 'agy08') row.status = 'COORDINATOR';
    else if (row.id === 'agy09' || row.id === 'agy10') row.status = 'MONITOR_ONLY';
    else if (!quotaBlock(row.status)) row.status = statuses[row.id] ?? '-';
    if (agyAccounts.includes(row.id)) row.task = statuses['task:' + row.id];
    const source = coverage[row.id === 'codex-main' ? 'codex' : row.id];
    row.unreadable = Boolean(source?.unreadable || (agyAccounts.includes(row.id) && incomplete));
    row.gaps = [
      source?.corrupt && source.corrupt + ' bad',
      source?.inProgress && source.inProgress + ' pending',
      row.unreadable && 'I/O',
    ].filter(Boolean);
  }
  const items = [...byItem.values()].sort((a, b) => b.at - a.at);
  if (incomplete)
    for (const item of items) {
      item.usage = null;
      item.wallMs = null;
    }
  return { accounts: Object.values(rows), items, incomplete, now };
}

const fmt = (n) => (count(n) ? n.toLocaleString('en-US') : unknown);
const compactTokens = new Intl.NumberFormat('en-US', {
  notation: 'compact',
  maximumSignificantDigits: 4,
});
const shortTokens = new Intl.NumberFormat('en-US', {
  notation: 'compact',
  maximumSignificantDigits: 2,
  useGrouping: false,
});
function usageText(u, format = fmt) {
  const values = [
    u?.input,
    u?.cachedInput,
    u && count(u.input) && count(u.cachedInput) ? u.input - u.cachedInput : null,
    u?.output,
  ];
  return values.some(count) ? values.map(format).join('/') : unknown;
}
const cachePct = (u) =>
  u?.input > 0 && count(u.cachedInput)
    ? ((100 * u.cachedInput) / u.input).toFixed(1) + '%'
    : unknown;

const quotaBlock = (status) => status === 'BLOCKED_QUOTA' || status === 'COOLDOWN';
const retryText = (row) => (quotaBlock(row.status) ? (row.retryAt ?? unknown) : '-');
const windowText = (row, usage, format) =>
  usage ? usageText(usage, format) : row.unreadable ? unknown : '-';
const partial = (gap) => 'PARTIAL (' + gap + ')';

function cellColor(cell) {
  if (cell === '-') return 90;
  if (['COORDINATOR', 'MONITOR_ONLY', 'TASK_RUNNING'].includes(cell)) return 36;
  if (
    ['LOGGED_IN', 'READY', 'TASK_READY', 'VERIFIED', 'VERIFIED_LOCAL', 'VERIFIED_PR'].includes(cell)
  )
    return 32;
  if (cell.startsWith('BLOCKED_') || cell.endsWith(' failed rounds')) return 31;
  if (
    [
      'COOLDOWN',
      'INCOMPLETE',
      'STALE',
      'TASK_DISABLED',
      'TASK_QUEUED',
      'TASK_MISSING',
      'TASK_UNKNOWN',
    ].includes(cell) ||
    cell.startsWith('PARTIAL (')
  )
    return 33;
  if (cell === unknown || cell === '?') return 90;
  const bar = /^[█░]{8} (\d+(?:\.\d+)?)%$/u.exec(cell);
  if (bar) {
    const used = Number(bar[1]);
    if (used > 85) return 31;
    return used >= 60 ? 33 : 32;
  }
  return null;
}

const sgr = (text, code) => '\x1b[' + code + 'm' + text + '\x1b[0m';
const visibleWidth = (line) => line.replace(/\x1b\[[0-9]+m/g, '').length;

export function clipStyled(line, start, width) {
  let column = 0;
  let style = '';
  let result = '';
  for (const part of line.split(/(\x1b\[[0-9]+m)/)) {
    if (part.startsWith('\x1b[')) {
      style = part === '\x1b[0m' ? '' : part;
      continue;
    }
    const from = Math.max(0, start - column);
    const to = Math.min(part.length, start + width - column);
    if (from < to) result += style + part.slice(from, to) + (style ? '\x1b[0m' : '');
    column += part.length;
  }
  return result;
}

function tableRows(rows, color, compact = false) {
  const widths = rows[0].map((_, column) =>
    rows.reduce((max, row) => Math.max(max, row[column].length), 0)
  );
  if (!color)
    return rows.map((row) =>
      row
        .map((cell, i) => cell.padEnd(widths[i]))
        .join(' | ')
        .trimEnd()
    );

  const separator = compact ? ' │' : ' │ ';
  const stroke = '─'.repeat(
    widths.reduce((sum, width) => sum + width, 0) + separator.length * (widths.length - 1) + 2
  );
  const border = (left, right) => sgr(left + stroke + right, 90);
  const cells = (row, header) =>
    sgr('│ ', 90) +
    row
      .map((cell, i) => {
        const code = header ? 36 : cellColor(cell);
        return (code ? sgr(cell, code) : cell) + ' '.repeat(widths[i] - cell.length);
      })
      .join(sgr(separator, 90)) +
    sgr(' │', 90);
  return [
    border('╭', '╮'),
    cells(rows[0], true),
    border('├', '┤'),
    ...rows.slice(1).map((row) => cells(row, false)),
    border('╰', '╯'),
  ];
}

function compactAccountRows(data) {
  const rows = [
    ['Account/model', 'Status/retry', '5h %', '7d %', '5h tokens', 'Today', '7d tokens'],
  ];
  const format = (value) => (count(value) ? shortTokens.format(value) : '?');
  for (const row of data.accounts) {
    const model = row.model ?? (row.unreadable ? unknown : '-');
    const quota = [row.quota?.fiveHour, row.quota?.sevenDay];
    const windows = [row.rolling, row.today, row.week].map((usage) =>
      windowText(row, usage, format).split('/')
    );
    const retryAt = retryText(row);
    const retry =
      retryAt === '-' || retryAt === unknown ? retryAt : localReset.format(new Date(retryAt));
    rows.push([
      row.id,
      row.status,
      ...quota.map((window) => quotaText(window, data.now, true, row.quota?.unreadable)),
      ...windows.map((parts) => parts.slice(0, 2).join('/')),
    ]);
    rows.push([
      model.length > 18 ? model.slice(0, 17) + '…' : model,
      row.task ?? retry,
      ...quota.map((window) =>
        window?.resetMs > data.now ? localReset.format(window.resetMs) : ''
      ),
      ...windows.map((parts) => parts.slice(2).join('/')),
    ]);
    if (row.task && retry !== '-') rows.push(['', retry, '', '', '', '', '']);
    for (const gap of row.gaps ?? []) rows.push(['', partial(gap), '', '', '', '', '']);
  }
  return rows;
}

export function renderDashboard(data, tab, { color = false, width = Infinity } = {}) {
  const paint = (str, code) => (color ? sgr(str, code) : str);
  const table = (rows) => tableRows(rows, color);
  const headings = ['Accounts and limits', 'Work items', 'Alerts'];
  const lines = [
    'AI Factory | ' + headings[tab - 1],
    ['Accounts', 'Work items', 'Alerts']
      .map((name, i) => paint(' ' + (i + 1) + ' ' + name + ' ', tab === i + 1 ? 7 : 90))
      .join(' ') + '   r Refresh   q Quit',
    '',
  ];
  if (data.incomplete)
    lines.push(paint('INCOMPLETE Factory telemetry. Item totals are UNKNOWN.', 33));
  if (tab === 1) {
    if (color) {
      lines.push(
        ...tableRows(compactAccountRows(data), true, true),
        'Quota used and reset in local time. STALE = reset passed. - = no data. UNKNOWN = read error.',
        'Token pairs: input/cache, then uncached/output. Rounded K/M/B. --once shows exact counts.',
        'TASK_READY = Windows Scheduler. READY = Factory ACL only. agy08 coordinates; agy09/10 are monitored.'
      );
      return lines.join('\n');
    }
    const columns = [
      'Account',
      'Status',
      'Model',
      'Retry (UTC)',
      '5h I/C/U/O',
      'Today I/C/U/O',
      '7d I/C/U/O',
    ];
    const showCoverage = data.accounts.some((row) => row.gaps?.length);
    const showTasks = data.accounts.some((row) => row.task);
    if (showTasks) columns.push('Task Scheduler');
    if (showCoverage) columns.push('Coverage');
    const renderAccounts = (format) =>
      table([
        columns,
        ...data.accounts.map((row) => [
          row.id,
          row.status,
          row.model ?? (row.unreadable ? unknown : '-'),
          retryText(row),
          windowText(row, row.rolling, format),
          windowText(row, row.today, format),
          windowText(row, row.week, format),
          ...(showTasks ? [row.task ?? '-'] : []),
          ...(showCoverage ? [row.gaps?.length ? partial(row.gaps.join(', ')) : ''] : []),
        ]),
      ]);
    const exact = renderAccounts(fmt);
    if (exact.some((line) => visibleWidth(line) > width)) {
      lines.push(...renderAccounts((n) => (count(n) ? compactTokens.format(n) : unknown)));
      lines.push('', 'K/M/B are rounded for display. --once shows exact counts.');
    } else {
      lines.push(...exact);
    }
    lines.push(
      '',

      'Provider quota used (% @ local reset, last local receipt)',
      ...table([
        ['Account', '5h', '7d'],
        ...data.accounts.map((row) => [
          row.id,
          quotaText(row.quota?.fiveHour, data.now, false, row.quota?.unreadable),
          quotaText(row.quota?.sevenDay, data.now, false, row.quota?.unreadable),
        ]),
      ]),
      'STALE = reset passed. - = no data. UNKNOWN = read error.',
      'TASK_READY = Windows Scheduler. READY = Factory ACL only. agy08 coordinates; agy09/10 are monitored.'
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
    lines.push(...table([columns, ...rows]));
    if (!data.items.length) lines.push('No local work item receipts.');
  } else {
    const alerts = [];
    for (const item of data.items) {
      if (item.status.startsWith('BLOCKED') || item.failed > 1)
        alerts.push([item.id, item.status, item.failed > 1 ? item.failed + ' failed rounds' : '']);
    }
    for (const account of data.accounts) {
      if (quotaBlock(account.status) || account.status === 'BLOCKED_ISOLATION')
        alerts.push([
          account.id,
          account.status,
          account.status === 'BLOCKED_ISOLATION'
            ? 'Factory rejected the directory permissions'
            : 'Retry ' + retryText(account),
        ]);
    }
    if (alerts.length || color) {
      lines.push(...table([['Item / account', 'Status', 'Detail'], ...alerts]));
    }
    if (!alerts.length) lines.push('No alerts in local receipts.');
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
  const scheduler =
    process.platform === 'win32'
      ? output(
          path.join(
            process.env.SystemRoot ?? 'C:\\Windows',
            'System32',
            'WindowsPowerShell',
            'v1.0',
            'powershell.exe'
          ),
          [
            '-NoLogo',
            '-NoProfile',
            '-NonInteractive',
            '-Command',
            String.raw`$ErrorActionPreference = 'Stop'
        Get-ScheduledTask -TaskPath '\ShipDe\' | ForEach-Object {
          if ($_.TaskName -match '^ShipDe-(agy(?:0[1-9]|10))$') {
            $Matches[1] + ' TASK_' + $_.State.ToString().ToUpperInvariant()
          }
        }`,
          ]
        )
      : null;
  const [pool, agy, codex, claude, tasks] = await Promise.all([
    output(process.execPath, [tool('./codex-profiles.mjs'), 'status']),
    output(process.execPath, [tool('./adapters/agy-pool.mjs')]),
    native('codex', ['login', 'status'], mainEnv),
    native('claude', ['auth', 'status', '--json']),
    scheduler,
  ]);
  const probes = {};
  if (tasks) {
    for (const account of agyAccounts)
      probes['task:' + account] =
        tasks.stderr || tasks.stdout === undefined ? 'TASK_UNKNOWN' : 'TASK_MISSING';
    for (const line of (tasks.stdout ?? '').split(/\r?\n/)) {
      const match = /^(agy(?:0[1-9]|10)) (TASK_(?:READY|RUNNING|DISABLED|QUEUED|UNKNOWN))$/.exec(
        line
      );
      if (match) probes['task:' + match[1]] = match[2];
    }
  }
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

export function frameUpdate(previous, next) {
  const changes = [];
  for (let index = 0; index < Math.max(previous.length, next.length); index++) {
    if (previous[index] !== next[index])
      changes.push(`\x1b[${index + 1};1H\x1b[2K` + (next[index] ?? ''));
  }
  return changes.join('');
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
  const claudeConfigDir = process.env.CLAUDE_CONFIG_DIR;
  if (values.once || !process.stdout.isTTY || !process.stdin.isTTY) {
    const probes = tab === 2 ? {} : probeAccounts();
    const data = await collectDashboard({ probes, claudeConfigDir, includeUsage: tab === 1 });
    console.log(renderDashboard(data, tab));
    return 0;
  }
  const input = process.stdin;
  const output = process.stdout;
  const originalRaw = input.isRaw;
  let data;
  const snapshots = new Map();
  let frame = [];
  let readError = false;
  let probes = {};
  let probeAt = 0;
  let busy = false;
  let pendingRefresh = false;
  const controller = new AbortController();
  let stopped = false;
  let offset = 0;
  let column = 0;
  const draw = () => {
    if (stopped) return;
    const width = Math.max(1, (output.columns || 80) - 1);
    const snapshot = snapshots.get(tab) ?? data;
    const lines = snapshot
      ? renderDashboard(snapshot, tab, { color: true, width }).split('\n')
      : ['Checking account access and reading receipts. q Quit'];
    const rows = output.rows || 24;
    const height = Math.max(0, rows - 4);
    offset = Math.min(offset, Math.max(0, lines.length - 3 - height));
    column = Math.min(
      column,
      lines.slice(3).reduce((max, line) => Math.max(max, visibleWidth(line) - width), 0)
    );
    const visible = [
      ...lines.slice(0, 3).map((line) => clipStyled(line, 0, width)),
      ...lines
        .slice(3 + offset, 3 + offset + height)
        .map((line) => clipStyled(line, column, width)),
      (readError
        ? '  Unable to refresh receipts. r Retry   q Quit'
        : '  j/k Up/down   h/l Left/right'
      ).slice(0, width),
    ].slice(0, rows);
    const update = frameUpdate(frame.slice(0, rows), visible);
    if (update) output.write(update);
    frame = visible;
  };
  const refresh = async () => {
    if (stopped) return;
    if (busy) {
      pendingRefresh = true;
      return;
    }
    busy = true;
    const activeTab = tab;
    try {
      const currentProbes =
        Date.now() - probeAt >= 60_000
          ? probeAccounts(controller.signal)
              .catch(() => ({}))
              .then((result) => {
                probes = result;
                probeAt = Date.now();
                return result;
              })
          : probes;
      const snapshot = await collectDashboard({
        probes: currentProbes,
        claudeConfigDir,
        includeUsage: activeTab === 1,
      });
      if (activeTab === tab) {
        data = snapshot;
        snapshots.set(activeTab, snapshot);
        readError = false;
        draw();
      }
    } catch {
      readError = true;
      draw();
    } finally {
      busy = false;
      if (pendingRefresh) {
        pendingRefresh = false;
        void refresh();
      }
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
      output.write('\x1b[?25h\x1b[?1049l');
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
    output.write('\x1b[?1049h\x1b[?25l');
    draw();
    void refresh();
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]))
  process.exitCode = await main(process.argv.slice(2));
