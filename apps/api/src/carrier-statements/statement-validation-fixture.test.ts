import assert from 'node:assert/strict';
import { FEE_COLUMNS, type StatementLine, validateStatement } from './statement-lines';
import {
  type BatchLineRow,
  buildValidationReport,
  type IssueGroupRow,
  type LineShapeRow,
  type LineTally,
  StoredValidationError,
} from './statement-validation';

const AMOUNT_COLUMNS = ['cod_vnd', ...FEE_COLUMNS] as const;
const amountOf = (l: StatementLine, c: (typeof AMOUNT_COLUMNS)[number]) =>
  c === 'cod_vnd' ? l.cod_vnd : l.fees[c];

export const HEADER =
  'waybill,source_order_id,batch_ref,reported_on,cod_vnd,fee_base_vnd,fee_surcharge_vnd,fee_cod_vnd,' +
  'fee_insurance_vnd,fee_return_vnd,fee_vat_vnd,charged_weight_g,batch_total_cod_vnd,batch_total_fee_vnd';
export const L1 = 'GH123,SO-1,B1,2026-11-30,150000,22000,1000,3000,0,0,2600,500,150000,48950';
export const L2 = 'GH124,,B1,2026-11-30,0,18000,0,0,500,0,1850,1200,150000,48950';
export const ONE = L1.replace('150000,48950', '150000,28600');
export const ID = '6f1c1c2e-8f5e-4a59-9a43-2c1d7f0b9e11';
export const ACCOUNT = '0b8f9d6a-3c2e-4f1b-8a7d-5e6f7a8b9c0d';

/**
 * What the importer stores (FEAT-IMP-04), and what the SQL tally, groups, per-batch rows and line
 * shapes of `statement-validation.service.ts` read back from it (each SQL expression in TS).
 */
export function stage(csv: string, keep = (_l: StatementLine) => true) {
  return stageOutput(validateStatement(csv), keep);
}

export function stageOutput(
  out: ReturnType<typeof validateStatement>,
  keep = (_l: StatementLine) => true
) {
  const n = (s: string) => out.lines.filter((l) => l.status === s).length;
  const header = {
    id: ID,
    carrier_account_id: ACCOUNT,
    revision: 1,
    status: out.status as string,
    line_count: out.lines.length,
    error_line_count: n('ERROR'),
    warning_line_count: n('WARNING'),
    batches: JSON.parse(JSON.stringify(out.batches)) as unknown,
  };
  const lines = out.lines.filter(keep);
  const has = (l: StatementLine, s: string) => l.issues.some((i) => i.severity === s);
  const amounts = (l: StatementLine) =>
    AMOUNT_COLUMNS.map((c) => amountOf(l, c)).filter((v): v is number => v !== null);
  const flagged = (l: StatementLine, c: string) =>
    l.issues.some((i) => i.field === c && (i.code === 'REQUIRED' || i.code === 'INVALID_AMOUNT'));
  const fees = (l: StatementLine) => FEE_COLUMNS.map((c) => l.fees[c]);
  const rowNumbers = lines.map((l) => l.row_number);
  const tally: LineTally = {
    stored: lines.length,
    valid: lines.filter((l) => l.status === 'VALID').length,
    warning: lines.filter((l) => l.status === 'WARNING').length,
    error: lines.filter((l) => l.status === 'ERROR').length,
    unknown_status: 0,
    blocking_lines: lines.filter((l) => has(l, 'BLOCKING')).length,
    warning_lines: lines.filter((l) => has(l, 'WARNING')).length,
    min_row: rowNumbers.length ? Math.min(...rowNumbers) : 1,
    max_row: Math.max(0, ...rowNumbers),
    malformed_issues: 0,
    missing_batch_ref: lines.filter((l) => l.status !== 'ERROR' && !l.batch_ref).length,
    amount_out_of_domain: lines.filter((l) => amounts(l).some((v) => v < 0 || v > 9_999_999_999))
      .length,
    fee_total_not_derived: lines.filter((l) => {
      const parts = fees(l);
      const sum = parts.includes(null) ? null : (parts as number[]).reduce((a, b) => a + b, 0);
      return l.fee_total_vnd !== sum;
    }).length,
    amount_null_unflagged: lines.filter((l) =>
      AMOUNT_COLUMNS.some((c) => (amountOf(l, c) === null) !== flagged(l, c))
    ).length,
  };
  const shapes = new Map<string, LineShapeRow>();
  for (const l of lines) {
    const shape = { status: l.status, blocking: has(l, 'BLOCKING'), issued: l.issues.length > 0 };
    const k = JSON.stringify(shape);
    const row = shapes.get(k) ?? { ...shape, line_count: 0 };
    row.line_count = (row.line_count as number) + 1;
    shapes.set(k, row);
  }
  const groups = new Map<string, IssueGroupRow & { rows: Set<number> }>();
  for (const l of lines) {
    for (const i of l.issues) {
      const k = `${i.severity}|${i.field}|${i.code}`;
      const g = groups.get(k) ?? {
        ...i,
        issue_count: 0,
        line_count: 0,
        first_rows: [],
        rows: new Set(),
      };
      g.issue_count = (g.issue_count as number) + 1;
      g.rows.add(l.row_number);
      groups.set(k, g);
    }
  }
  const rows = [...groups.values()].map(({ rows: r, ...g }) => {
    const sorted = [...r].sort((a, b) => a - b);
    return { ...g, line_count: sorted.length, first_rows: sorted.slice(0, 5) };
  });
  const perBatch = new Map<string, BatchLineRow>();
  for (const l of lines) {
    if (!l.batch_ref) continue;
    const b = perBatch.get(l.batch_ref) ?? {
      batch_ref: l.batch_ref,
      line_count: 0,
      blocking_lines: 0,
      cod_total_vnd: 0,
      fee_total_vnd: 0,
    };
    b.line_count = (b.line_count as number) + 1;
    b.blocking_lines = (b.blocking_lines as number) + (has(l, 'BLOCKING') ? 1 : 0);
    b.cod_total_vnd = (b.cod_total_vnd as number) + (l.cod_vnd ?? 0);
    b.fee_total_vnd = (b.fee_total_vnd as number) + (l.fee_total_vnd ?? 0);
    perBatch.set(l.batch_ref, b);
  }
  const lineBatches = [...perBatch.values()];
  return { header, tally, groups: rows.reverse(), lineBatches, shapes: [...shapes.values()] };
}

export type Staged = ReturnType<typeof stage>;

export const report = (s: Staged) =>
  buildValidationReport(s.header, s.tally, s.groups, s.lineBatches, s.shapes);

/**
 * In-domain disagreements between the header and the stored lines: on their own each reads as 200
 * LINES_UNACCOUNTED (D3). Paired with a broken stored value, the broken value must still win.
 */
const MISMATCHES: Record<string, (x: Staged) => void> = {
  'a declared line that is not stored': (x) => {
    x.header.line_count += 1;
  },
  'a stored batch reference without a record': (x) => {
    x.lineBatches.push({
      batch_ref: 'B9',
      line_count: 1,
      blocking_lines: 0,
      cod_total_vnd: 0,
      fee_total_vnd: 0,
    });
  },
};

/**
 * Every case must end as StoredValidationError (500 INTERNAL_ERROR through the filter, D6), alone
 * and together with each accounting mismatch: no domain check may sit behind an accounting result.
 */
export function failsClosed(base: Staged, cases: Record<string, (x: Staged) => void>) {
  assert.doesNotThrow(() => report(base), 'the stored data as written reads');
  const variants: Array<[string, (x: Staged) => void]> = [
    ['alone', () => {}],
    ...Object.entries(MISMATCHES),
  ];
  const missed: string[] = [];
  for (const [variant, mismatch] of variants) {
    const unaccounted = structuredClone(base);
    mismatch(unaccounted);
    if (variant !== 'alone') {
      const r = report(unaccounted);
      assert.equal(r.lines.accounted, false, variant);
      assert.ok(r.blocking_reasons.includes('LINES_UNACCOUNTED'), variant);
    }
    for (const [name, breakIt] of Object.entries(cases)) {
      const copy = structuredClone(base);
      mismatch(copy);
      breakIt(copy);
      try {
        report(copy);
        missed.push(`${name} (${variant})`);
      } catch (e) {
        assert.ok(e instanceof StoredValidationError, `${name} (${variant}): ${e}`);
      }
    }
  }
  // Every case is tried, so a RED run lists each broken value that did not fail closed.
  assert.deepEqual(missed, [], 'stored values read without failing closed');
}
