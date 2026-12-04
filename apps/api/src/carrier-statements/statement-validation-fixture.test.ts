import assert from 'node:assert/strict';
import { FEE_COLUMNS, type StatementLine, validateStatement } from './statement-lines';
import {
  type BatchLineRow,
  buildValidationReport,
  type IssueGroupRow,
  type LineShapeRow,
  type LineTally,
  type StoredLineRow,
  StoredValidationError,
} from './statement-validation';

const AMOUNT_COLUMNS = ['cod_vnd', ...FEE_COLUMNS] as const;

export const HEADER =
  'waybill,source_order_id,batch_ref,reported_on,cod_vnd,fee_base_vnd,fee_surcharge_vnd,fee_cod_vnd,' +
  'fee_insurance_vnd,fee_return_vnd,fee_vat_vnd,charged_weight_g,batch_total_cod_vnd,batch_total_fee_vnd';
export const L1 = 'GH123,SO-1,B1,2026-11-30,150000,22000,1000,3000,0,0,2600,500,150000,48950';
export const L2 = 'GH124,,B1,2026-11-30,0,18000,0,0,500,0,1850,1200,150000,48950';
export const ONE = L1.replace('150000,48950', '150000,28600');
export const ID = '6f1c1c2e-8f5e-4a59-9a43-2c1d7f0b9e11';
export const ACCOUNT = '0b8f9d6a-3c2e-4f1b-8a7d-5e6f7a8b9c0d';

/** One stored line exactly as the per-line read of `statement-validation.service.ts` returns it. */
export function storedRow(l: StatementLine): StoredLineRow {
  const text = (n: number | null) => (n === null ? null : String(n));
  return {
    row_number: l.row_number,
    status: l.status,
    waybill: l.waybill,
    source_order_id: l.source_order_id,
    batch_ref: l.batch_ref,
    reported_on: l.reported_on,
    cod_vnd: text(l.cod_vnd),
    ...Object.fromEntries(FEE_COLUMNS.map((f) => [f, text(l.fees[f])])),
    fee_total_vnd: text(l.fee_total_vnd),
    charged_weight_g: l.charged_weight_g,
    // carrier-statements.service.ts `lineRow`: an issue-free line is stored as NULL.
    issues: l.issues.length ? JSON.parse(JSON.stringify(l.issues)) : null,
  } as StoredLineRow;
}

/** The stored import header the writer's output gives (carrier-statements.service.ts). */
export function headerOf(out: ReturnType<typeof validateStatement>) {
  const n = (s: string) => out.lines.filter((l) => l.status === s).length;
  return {
    id: ID,
    carrier_account_id: ACCOUNT,
    revision: 1,
    status: out.status as string,
    line_count: out.lines.length,
    error_line_count: n('ERROR'),
    warning_line_count: n('WARNING'),
    batches: JSON.parse(JSON.stringify(out.batches)) as unknown,
  };
}
export type StoredHeader = ReturnType<typeof headerOf>;

/**
 * What the importer stores (FEAT-IMP-04), and what the SQL tally, groups, per-batch rows, line
 * shapes and lines of `statement-validation.service.ts` read back from it (each SQL expression in
 * TS, over the stored rows, so a mutated stored row reads back as the database would).
 */
export function stage(csv: string, keep = (_l: StatementLine) => true) {
  return stageOutput(validateStatement(csv), keep);
}

export function stageOutput(
  out: ReturnType<typeof validateStatement>,
  keep = (_l: StatementLine) => true
) {
  return stageStored(headerOf(out), out.lines.filter(keep).map(storedRow));
}

const str = (v: unknown) => (typeof v === 'string' ? v : null);
const elements = (r: StoredLineRow) => (Array.isArray(r.issues) ? (r.issues as unknown[]) : []);
const key = (i: unknown, k: string) =>
  typeof i === 'object' && i !== null ? str((i as Record<string, unknown>)[k]) : null;
const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));

export function stageStored(header: StoredHeader, rows: StoredLineRow[]) {
  const lines = structuredClone(rows);
  const has = (r: StoredLineRow, s: string) => elements(r).some((i) => key(i, 'severity') === s);
  const amounts = (r: StoredLineRow) =>
    AMOUNT_COLUMNS.map((c) => num(r[c])).filter((v): v is number => v !== null);
  const flagged = (r: StoredLineRow, c: string) =>
    elements(r).some(
      (i) => key(i, 'field') === c && ['REQUIRED', 'INVALID_AMOUNT'].includes(key(i, 'code') ?? '')
    );
  const rowNumbers = lines.map((l) => l.row_number as number);
  const status = (s: string) => lines.filter((l) => l.status === s).length;
  const statuses = ['VALID', 'WARNING', 'ERROR'];
  const tally: LineTally = {
    stored: lines.length,
    valid: status('VALID'),
    warning: status('WARNING'),
    error: status('ERROR'),
    unknown_status: lines.filter((l) => !statuses.includes(l.status as string)).length,
    blocking_lines: lines.filter((l) => has(l, 'BLOCKING')).length,
    warning_lines: lines.filter((l) => has(l, 'WARNING')).length,
    min_row: rowNumbers.length ? Math.min(...rowNumbers) : 1,
    max_row: Math.max(0, ...rowNumbers),
    malformed_issues: lines.filter(
      (l) => l.issues !== null && (!Array.isArray(l.issues) || !l.issues.length)
    ).length,
    missing_batch_ref: lines.filter(
      (l) => ['VALID', 'WARNING'].includes(l.status as string) && !l.batch_ref
    ).length,
    amount_out_of_domain: lines.filter((l) => amounts(l).some((v) => v < 0 || v > 9_999_999_999))
      .length,
    fee_total_not_derived: lines.filter((l) => {
      const parts = FEE_COLUMNS.map((c) => num(l[c]));
      const sum = parts.includes(null) ? null : (parts as number[]).reduce((a, b) => a + b, 0);
      return num(l.fee_total_vnd) !== sum;
    }).length,
    amount_null_unflagged: lines.filter((l) =>
      AMOUNT_COLUMNS.some((c) => (l[c] === null) !== flagged(l, c))
    ).length,
  };
  const shapes = new Map<string, LineShapeRow>();
  for (const l of lines) {
    const shape = {
      status: l.status,
      blocking: has(l, 'BLOCKING'),
      issued: elements(l).length > 0,
    };
    const k = JSON.stringify(shape);
    const row = shapes.get(k) ?? { ...shape, line_count: 0 };
    row.line_count = (row.line_count as number) + 1;
    shapes.set(k, row);
  }
  const groups = new Map<string, IssueGroupRow & { rows: Set<number> }>();
  for (const l of lines) {
    for (const i of elements(l)) {
      const g0 = { severity: key(i, 'severity'), field: key(i, 'field'), code: key(i, 'code') };
      const k = JSON.stringify(g0);
      const g = groups.get(k) ?? {
        ...g0,
        issue_count: 0,
        line_count: 0,
        first_rows: [],
        rows: new Set<number>(),
      };
      g.issue_count = (g.issue_count as number) + 1;
      g.rows.add(l.row_number as number);
      groups.set(k, g);
    }
  }
  const groupRows = [...groups.values()].map(({ rows: r, ...g }) => {
    const sorted = [...r].sort((a, b) => a - b);
    return { ...g, line_count: sorted.length, first_rows: sorted.slice(0, 5) };
  });
  const perBatch = new Map<string, BatchLineRow>();
  for (const l of lines) {
    if (l.batch_ref === null) continue;
    const ref = l.batch_ref as string;
    const b = perBatch.get(ref) ?? {
      batch_ref: ref,
      line_count: 0,
      blocking_lines: 0,
      cod_total_vnd: 0,
      fee_total_vnd: 0,
    };
    b.line_count = (b.line_count as number) + 1;
    b.blocking_lines = (b.blocking_lines as number) + (has(l, 'BLOCKING') ? 1 : 0);
    b.cod_total_vnd = (b.cod_total_vnd as number) + (num(l.cod_vnd) ?? 0);
    b.fee_total_vnd = (b.fee_total_vnd as number) + (num(l.fee_total_vnd) ?? 0);
    perBatch.set(ref, b);
  }
  return {
    header: structuredClone(header),
    tally,
    groups: groupRows.reverse(),
    lineBatches: [...perBatch.values()],
    shapes: [...shapes.values()],
    lines: lines.sort((a, b) => (a.row_number as number) - (b.row_number as number)),
  };
}

export type Staged = ReturnType<typeof stage>;

export const report = (s: Staged) =>
  buildValidationReport(s.header, s.tally, s.groups, s.lineBatches, s.shapes, s.lines);

/**
 * Every case must end as StoredValidationError (500 INTERNAL_ERROR through the filter, D6). Round
 * 8: the former accounting-mismatch variants (a declared line not stored, a stored reference
 * without a record) are no longer D3: neither is a writer output with lines lost, so each is a 500
 * of its own (statement-validation-lines.ts); the domain pass still runs in full before accounting.
 */
export function failsClosed(base: Staged, cases: Record<string, (x: Staged) => void>) {
  assert.doesNotThrow(() => report(base), 'the stored data as written reads');
  const missed: string[] = [];
  for (const [name, breakIt] of Object.entries(cases)) {
    const copy = structuredClone(base);
    breakIt(copy);
    try {
      report(copy);
      missed.push(name);
    } catch (e) {
      assert.ok(e instanceof StoredValidationError, `${name}: ${e}`);
    }
  }
  // Every case is tried, so a RED run lists each broken value that did not fail closed.
  assert.deepEqual(missed, [], 'stored values read without failing closed');
}

/** Deterministic PRNG (mulberry32) so a failing input can be replayed. */
export function rng(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const COLUMNS = HEADER.split(',');
const FEES = COLUMNS.filter((c) => c.startsWith('fee_'));

/** A varied template v1 file: several batches, matched or not, and every kind of line issue. */
export function randomFile(next: () => number, seed: number) {
  const pick = <T>(xs: readonly T[]) => xs[Math.floor(next() * xs.length)];
  const amount = () => String(pick([0, 1, 500, 22000, 9_999_999_999, Math.floor(next() * 1e6)]));
  const out: string[] = [HEADER];
  const batches = 1 + Math.floor(next() * 3);
  for (let b = 0; b < batches; b++) {
    const ref = pick(['B1', 'B2', `R-${seed}.${b}/x`, 'Z']);
    const cells = Array.from({ length: 1 + Math.floor(next() * 6) }, (_, i) => {
      const c: Record<string, string> = {
        waybill: `W${seed}-${b}-${i}`,
        source_order_id: pick(['', 'SO-1']),
        batch_ref: ref,
        reported_on: '2026-11-30',
        cod_vnd: amount(),
        charged_weight_g: String(1 + Math.floor(next() * 9000)),
      };
      for (const f of FEES) c[f] = amount();
      return c;
    });
    const cod = cells.reduce((s, c) => s + Number(c.cod_vnd), 0);
    const fee = cells.reduce((s, c) => s + FEES.reduce((t, f) => t + Number(c[f]), 0), 0);
    const matched = next() < 0.6;
    for (const c of cells) {
      c.batch_total_cod_vnd = String(matched ? cod : cod + 1);
      c.batch_total_fee_vnd = String(fee);
    }
    const mutations: Array<(c: Record<string, string>) => void> = [
      (c) => (c.charged_weight_g = ''),
      (c) => (c.charged_weight_g = '5kg'),
      (c) => (c.cod_vnd = pick(['', 'x', '1.5'])),
      (c) => (c[pick(FEES)] = pick(['', '-1'])),
      (c) => (c.batch_total_cod_vnd = ''),
      (c) => (c.batch_total_fee_vnd = '1'),
      (c) => (c.waybill = pick(['', 'G H'])),
      (c) => (c.batch_ref = pick(['', 'b r'])),
      (c) => (c.reported_on = '2026-02-30'),
      (c) => (c.source_order_id = 'x'.repeat(129)),
      (c) => (c.waybill = cells[0].waybill),
    ];
    for (const c of cells) {
      if (next() < 0.3) pick(mutations)(c);
      out.push(COLUMNS.map((k) => c[k]).join(',') + (next() < 0.03 ? ',extra' : ''));
      if (next() < 0.05) out.push('');
    }
  }
  return out.join(next() < 0.5 ? '\r\n' : '\n');
}
