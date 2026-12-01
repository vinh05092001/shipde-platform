#!/usr/bin/env node
// Token usage per day, source and model, read from logs that already exist on
// this machine: Claude Code transcripts, Codex session logs (the main home and
// each codex-N profile) and the factory's own telemetry. Read-only.
//
// Only counts, model names, dates and source labels are printed. Message text,
// prompts, file paths and account ids are never read into the output. A record
// whose counts cannot be read is counted as unknown, never estimated.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const FIELDS = ['input', 'cachedInput', 'cacheWrite', 'output'];
const count = (v) => (Number.isSafeInteger(v) && v >= 0 ? v : null);
// Model and adapter names come from logs, so only short plain identifiers are printed.
export const label = (v) =>
  typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,63}$/.test(v) ? v : 'UNKNOWN';

/** Local calendar date of an ISO timestamp, or null. */
export function localDate(ts) {
  const t = Date.parse(ts ?? '');
  if (Number.isNaN(t)) return null;
  const d = new Date(t);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Totals keyed by date, source and model. */
export function createTotals() {
  const rows = new Map();
  return {
    add(date, source, model, usage) {
      model = label(model);
      const key = [date ?? 'UNKNOWN', source, model].join('\u0000');
      const row = rows.get(key) ?? {
        date: date ?? 'UNKNOWN',
        source,
        model,
        records: 0,
        unknownRecords: 0,
        input: 0,
        cachedInput: 0,
        cacheWrite: 0,
        output: 0,
        unknownFields: new Set(),
      };
      row.records += 1;
      if (!usage) row.unknownRecords += 1;
      else
        for (const f of FIELDS) {
          if (usage[f] === null || usage[f] === undefined) row.unknownFields.add(f);
          else row[f] += usage[f];
        }
      rows.set(key, row);
    },
    rows: () =>
      [...rows.values()]
        .map(({ unknownFields, ...r }) => {
          const allUnknown = r.unknownRecords > 0;
          for (const f of FIELDS) if (allUnknown || unknownFields.has(f)) r[f] = 'UNKNOWN';
          return r;
        })
        .sort(
          (a, b) =>
            a.date.localeCompare(b.date) ||
            a.source.localeCompare(b.source) ||
            a.model.localeCompare(b.model)
        ),
  };
}

/**
 * One Claude Code transcript line. Each API response can appear on several
 * lines (one per content block) with the same message id, so it counts once.
 */
export function claudeRecord(obj, seen) {
  if (obj?.type !== 'assistant' || !obj.message?.usage) return null;
  const id = obj.message.id ?? obj.requestId;
  if (id) {
    if (seen.has(id)) return null;
    seen.add(id);
  }
  const u = obj.message.usage;
  const input = count(u.input_tokens);
  const output = count(u.output_tokens);
  const read = count(u.cache_read_input_tokens);
  const write = count(u.cache_creation_input_tokens);
  const usage =
    input === null || output === null
      ? null
      : {
          // Total input includes cache reads and writes; unknown if either is unknown.
          input: read === null || write === null ? null : input + read + write,
          cachedInput: read,
          cacheWrite: write,
          output,
        };
  return { date: localDate(obj.timestamp), model: obj.message.model, usage };
}

/**
 * One Codex session line. turn_context gives the model for a turn;
 * token_usage_record gives the usage of one response, counted once per id.
 */
export function codexRecord(obj, state) {
  const p = obj?.payload;
  if (obj?.type === 'turn_context' && p?.turn_id && typeof p.model === 'string') {
    state.models.set(p.turn_id, p.model);
    return null;
  }
  if (obj?.type !== 'token_usage_record' || !p?.usage) return null;
  const id = p.response_id;
  if (id) {
    if (state.seen.has(id)) return null;
    state.seen.add(id);
  }
  const input = count(p.usage.input_tokens);
  const output = count(p.usage.output_tokens);
  const cached = count(p.usage.cached_input_tokens);
  const usage =
    input === null || output === null || cached === null || cached > input
      ? null
      : {
          input,
          cachedInput: cached,
          cacheWrite: count(p.usage.cache_write_input_tokens),
          output,
        };
  return { date: localDate(obj.timestamp), model: state.models.get(p.turn_id), usage };
}

/** One factory telemetry round. Its tokens are already UNKNOWN when no receipt existed. */
export function factoryRecord(obj) {
  if (!obj || typeof obj !== 'object' || !('tokens' in obj)) return null;
  const t = obj.tokens && typeof obj.tokens === 'object' ? obj.tokens : null;
  const input = count(t?.input);
  const output = count(t?.output);
  // Codex receipts name it cachedInput, Claude receipts cacheRead; either may be UNKNOWN.
  const cached = count(t && ('cachedInput' in t ? t.cachedInput : t.cacheRead));
  const usage =
    !t || input === null || output === null || (cached !== null && cached > input)
      ? null
      : { input, cachedInput: cached, cacheWrite: count(t.cacheWrite), output };
  const model =
    obj.upstreamModel && obj.upstreamModel !== 'UNKNOWN'
      ? obj.upstreamModel
      : obj.requestedModel
        ? 'requested:' + obj.requestedModel
        : 'UNKNOWN';
  return { date: localDate(obj.at), model, usage, adapter: obj.adapter };
}

const known = (v) => (Number.isSafeInteger(v) && v >= 0 ? v : 'UNKNOWN');

/**
 * One row per factory round: what was asked for, what answered, the tokens it
 * took and how the round ended. Counts follow the same unknown rules as the
 * summary; labels are plain identifiers or UNKNOWN.
 */
export function factoryRound(obj) {
  if (!obj || typeof obj !== 'object' || typeof obj.id !== 'string') return null;
  const usage = factoryRecord({ ...obj, tokens: obj.tokens ?? 'UNKNOWN' })?.usage ?? null;
  const input = usage?.input ?? null;
  const cached = usage?.cachedInput ?? null;
  const wallMs = Number.isFinite(obj.roundWallMs) ? obj.roundWallMs : obj.writerWallMs;
  return {
    // One canonical form, so a row is always one physical line.
    at:
      typeof obj.at === 'string' && !Number.isNaN(Date.parse(obj.at))
        ? new Date(Date.parse(obj.at)).toISOString()
        : 'UNKNOWN',
    workItemId: label(obj.id),
    attempt: known(obj.attempt),
    round: known(obj.round),
    adapter: label(obj.adapter),
    profile: label(obj.profile),
    requestedModel: label(obj.requestedModel),
    requestedEffort: label(obj.requestedEffort),
    upstreamModel: label(obj.upstreamModel),
    input: input ?? 'UNKNOWN',
    cached: cached ?? 'UNKNOWN',
    uncached: input !== null && cached !== null ? input - cached : 'UNKNOWN',
    output: usage?.output ?? 'UNKNOWN',
    wallSec: Number.isFinite(wallMs) && wallMs >= 0 ? Math.round(wallMs / 100) / 10 : 'UNKNOWN',
    status: label(obj.status),
  };
}

export async function factoryRounds(file) {
  const status = { files: 0, unreadable: 0, corrupt: 0, inProgress: 0, missing: false };
  const rows = [];
  if (!fs.existsSync(file)) return { rows, status: { ...status, missing: true } };
  status.files = 1;
  await eachJson(
    file,
    null,
    (obj) => {
      const r = factoryRound(obj);
      if (r) rows.push(r);
    },
    status
  );
  return { rows, status };
}

function jsonlFiles(root, since, status) {
  const out = [];
  const walk = (dir) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (err) {
      // A missing root means no data; any other failure means the collection is incomplete.
      if (dir !== root || err.code !== 'ENOENT') status.unreadable += 1;
      else status.missing = true;
      return;
    }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full);
      else if (e.isFile() && e.name.endsWith('.jsonl')) {
        try {
          if (fs.statSync(full).mtimeMs >= since) out.push(full);
        } catch {
          // A file that disappears while scanning is skipped.
        }
      }
    }
  };
  walk(root);
  status.files += out.length;
  return out;
}

async function eachJson(file, marker, fn, status) {
  try {
    const size = (await fs.promises.stat(file)).size;
    if (size === 0) return;
    const input = fs.createReadStream(file, { encoding: 'utf8', start: 0, end: size - 1 });
    const lines = readline.createInterface({ input, crlfDelay: Infinity });
    let endedWithNewline = false;
    input.on('data', (chunk) => {
      endedWithNewline = chunk.endsWith('\n');
    });
    // A failed line is held until the next line arrives: only the very last line
    // of a file still being written (no newline yet) is "in progress", not corrupt.
    let held = false;
    for await (const line of lines) {
      if (held) {
        status.corrupt += 1;
        held = false;
      }
      // A null marker means every non-blank line must be a record (factory telemetry).
      if (!line.trim() || (marker !== null && !line.includes(marker))) continue;
      try {
        fn(JSON.parse(line));
      } catch {
        held = true;
      }
    }
    if (held) {
      if (endedWithNewline) status.corrupt += 1;
      else status.inProgress += 1;
    }
  } catch {
    status.unreadable += 1;
  }
}

/** Codex homes: the main one and each codex-N profile, labelled without paths. */
export function codexHomes(home = os.homedir()) {
  const homes = [{ label: 'codex', dir: path.join(home, '.codex', 'sessions') }];
  const pool = path.join(home, '.codex-pool');
  for (let n = 1; n <= 5; n += 1)
    homes.push({ label: 'codex-' + n, dir: path.join(pool, 'codex-' + n, 'sessions') });
  return homes;
}

export async function summarize({
  sinceDate,
  home = os.homedir(),
  claudeRoot = path.join(home, '.claude', 'projects'),
  repoRoot,
  claudeConfigDir,
  factoryFiles = [],
  onRecord,
  onCodexQuota,
} = {}) {
  const totals = createTotals();
  const sources = {};
  const statusFor = (name) =>
    (sources[name] ??= { files: 0, unreadable: 0, corrupt: 0, inProgress: 0, missing: false });
  // Files untouched since the start date cannot hold newer records.
  const since = Date.parse(sinceDate + 'T00:00:00') || 0;
  const keep = (date) => date !== null && date >= sinceDate;

  // A response copied into a resumed or forked transcript counts once per source.
  const claudeSeen = new Set();
  const claudeRoots = new Set(
    [
      claudeRoot,
      repoRoot && path.join(repoRoot, '.claude', 'projects'),
      claudeConfigDir && path.join(claudeConfigDir, 'projects'),
    ]
      .filter(Boolean)
      .map((dir) => path.resolve(dir))
  );
  const claudeStatus = statusFor('claude');
  const claudeFiles = [...claudeRoots].flatMap((dir) => jsonlFiles(dir, since, claudeStatus));
  for (const file of claudeFiles) {
    await eachJson(
      file,
      '"usage"',
      (obj) => {
        const r = claudeRecord(obj, claudeSeen);
        if (r && keep(r.date)) {
          if (onRecord) onRecord('claude', obj.timestamp, r.usage, r.model);
          else totals.add(r.date, 'claude', r.model, r.usage);
        }
      },
      claudeStatus
    );
  }
  for (const { label, dir } of codexHomes(home)) {
    // Response ids are unique per source; turn models belong to one session file.
    const seen = new Set();
    for (const file of jsonlFiles(dir, since, statusFor(label))) {
      const state = { models: new Map(), seen };
      await eachJson(
        file,
        '"t',
        (obj) => {
          if (
            onCodexQuota &&
            obj.type === 'event_msg' &&
            obj.payload?.type === 'token_count' &&
            obj.payload.rate_limits
          )
            onCodexQuota(label, obj.timestamp, obj.payload.rate_limits);
          const r = codexRecord(obj, state);
          if (r && keep(r.date)) {
            if (onRecord) onRecord(label, obj.timestamp, r.usage, r.model);
            else totals.add(r.date, label, r.model, r.usage);
          }
        },
        statusFor(label)
      );
    }
  }
  for (const file of factoryFiles) {
    const status = statusFor('factory');
    if (!fs.existsSync(file)) {
      status.missing = true;
      continue;
    }
    status.files += 1;
    await eachJson(
      file,
      null,
      (obj) => {
        const r = factoryRecord(obj);
        if (r && keep(r.date)) totals.add(r.date, 'factory:' + label(r.adapter), r.model, r.usage);
      },
      status
    );
  }
  return { rows: totals.rows(), sources };
}

const ROUND_COLUMNS = [
  'at',
  'workItemId',
  'attempt',
  'round',
  'adapter',
  'profile',
  'requestedModel',
  'requestedEffort',
  'upstreamModel',
  'input',
  'cached',
  'uncached',
  'output',
  'wallSec',
  'status',
];
const NUMERIC = new Set(['attempt', 'round', 'input', 'cached', 'uncached', 'output', 'wallSec']);

function formatRounds(rows) {
  const body = rows.map((r) => ROUND_COLUMNS.map((c) => String(r[c])));
  const widths = ROUND_COLUMNS.map((h, i) => Math.max(h.length, ...body.map((b) => b[i].length)));
  const line = (cells) =>
    cells
      .map((c, i) => (NUMERIC.has(ROUND_COLUMNS[i]) ? c.padStart(widths[i]) : c.padEnd(widths[i])))
      .join('  ');
  return [line(ROUND_COLUMNS), ...body.map(line)].join('\n');
}

function format(rows) {
  const head = [
    'date',
    'source',
    'model',
    'calls',
    'unknown',
    'input',
    'cached',
    'cacheWrite',
    'output',
  ];
  const body = rows.map((r) =>
    [
      r.date,
      r.source,
      r.model,
      r.records,
      r.unknownRecords,
      r.input,
      r.cachedInput,
      r.cacheWrite,
      r.output,
    ].map(String)
  );
  const widths = head.map((h, i) => Math.max(h.length, ...body.map((b) => b[i].length)));
  const line = (cells) =>
    cells.map((c, i) => (i < 3 ? c.padEnd(widths[i]) : c.padStart(widths[i]))).join('  ');
  return [line(head), ...body.map(line)].join('\n');
}

// Factory rounds are also in the writer CLI's own session log, so the two are
// overlapping evidence of the same calls and are never added together.
const OVERLAP_NOTE =
  'factory:* rows repeat calls that also appear in the codex/claude rows; do not add them together.';

function collectionLines(sources) {
  return Object.entries(sources).map(([name, s]) => {
    const problems = [
      s.unreadable && s.unreadable + ' unreadable',
      s.corrupt && s.corrupt + ' corrupt',
      s.inProgress && s.inProgress + ' pending last line',
    ]
      .filter(Boolean)
      .join(', ');
    const state = problems
      ? 'INCOMPLETE (' + problems + ')'
      : s.missing && !s.files
        ? 'no data'
        : 'ok';
    return name + ': ' + s.files + ' files, ' + state;
  });
}

const USAGE =
  'Usage: node tools/factory/usage-summary.mjs [--days 1..366] [--json]\n' +
  '       node tools/factory/usage-summary.mjs --per-item [--telemetry FILE] [--json]';

/** Only the documented options, each once; anything else is a usage error. */
export function parseArgs(argv) {
  const out = { json: false, perItem: false, days: 7, telemetry: null };
  const seen = new Set();
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (seen.has(a)) return { error: 'repeated option ' + a };
    seen.add(a);
    if (a === '--json') out.json = true;
    else if (a === '--per-item') out.perItem = true;
    else if (a === '--days' || a === '--telemetry') {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith('--')) return { error: a + ' needs a value' };
      i += 1;
      if (a === '--days') out.days = Number(value);
      else out.telemetry = value;
    } else return { error: 'unknown option ' + a };
  }
  if (!Number.isInteger(out.days) || out.days < 1 || out.days > 366)
    return { error: '--days must be 1 to 366' };
  if (out.telemetry && !out.perItem) return { error: '--telemetry applies to --per-item' };
  if (out.perItem && seen.has('--days')) return { error: '--days does not apply to --per-item' };
  return out;
}

async function main(argv) {
  const opts = parseArgs(argv);
  if (opts.error) {
    console.error(opts.error);
    console.error(USAGE);
    return 2;
  }
  const telemetryFile = path.resolve(opts.telemetry ?? path.join('.factory', 'telemetry.jsonl'));
  if (opts.perItem) {
    const { rows, status } = await factoryRounds(telemetryFile);
    const state = collectionLines({ factory: status })[0];
    if (opts.json) console.log(JSON.stringify({ source: state, rows }, null, 2));
    else console.log([formatRounds(rows), '', state].join('\n'));
    return status.unreadable || status.corrupt || status.inProgress ? 1 : 0;
  }
  const start = new Date();
  start.setDate(start.getDate() - (opts.days - 1));
  const sinceDate = localDate(start.toISOString());
  const { rows, sources } = await summarize({
    sinceDate,
    factoryFiles: [telemetryFile],
    repoRoot: process.cwd(),
    claudeConfigDir: process.env.CLAUDE_CONFIG_DIR,
  });
  if (opts.json)
    console.log(JSON.stringify({ since: sinceDate, note: OVERLAP_NOTE, sources, rows }, null, 2));
  else console.log([format(rows), '', OVERLAP_NOTE, ...collectionLines(sources)].join('\n'));
  // An incomplete collection is reported and fails, so a partial table is never read as complete.
  return Object.values(sources).some((x) => x.unreadable || x.corrupt || x.inProgress) ? 1 : 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
