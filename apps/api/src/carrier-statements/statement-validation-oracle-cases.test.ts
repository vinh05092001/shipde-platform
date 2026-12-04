import type { StoredLineRow } from './statement-validation';
import { HEADER, type StoredHeader } from './statement-validation-fixture.test';
import { COLUMNS, has, type Issue, issuesOf, type Rec } from './statement-validation-oracle.test';

// FEAT-IMP-02 D3/D6 rounds 10-11: the cases the exhaustive oracle
// (statement-validation-oracle.unit.spec.ts) runs, and the report it expects for a readable one.

/**
 * The report the oracle expects for a readable import, from the stored values alone (OpenAPI
 * `CarrierStatementValidation`): `blank` is the number of skipped blank records it found.
 */
export function expectedReport(header: StoredHeader, stored: StoredLineRow[], blank: number) {
  const records = header.batches as Rec[];
  const status = (s: string) => stored.filter((l) => l.status === s).length;
  const control = (s: string) => records.filter((r) => r.control_status === s).length;
  const accounted = stored.length === header.line_count;
  const reasons: string[] = [];
  if (status('ERROR')) reasons.push('LINE_ERRORS');
  if (control('MISMATCH')) reasons.push('BATCH_MISMATCH');
  if (control('UNVERIFIABLE')) reasons.push('BATCH_UNVERIFIABLE');
  if (!accounted) reasons.push('LINES_UNACCOUNTED');
  type Group = Issue & { rows: number[] };
  const groups = new Map<string, Group>();
  const inRowOrder = [...stored].sort(
    (a, b) => (a.row_number as number) - (b.row_number as number)
  );
  for (const l of inRowOrder) {
    for (const i of issuesOf(l)) {
      const key = `${i.severity === 'BLOCKING' ? 0 : 1}\u0000${i.field}\u0000${i.code}`;
      const g = groups.get(key) ?? { severity: i.severity, field: i.field, code: i.code, rows: [] };
      g.rows.push(l.row_number as number);
      groups.set(key, g);
    }
  }
  const issues = [...groups.keys()]
    .sort((a, b) => (a < b ? -1 : 1))
    .map((k) => {
      const { rows, ...g } = groups.get(k) as Group;
      const n = rows.length;
      return { ...g, issue_count: n, line_count: n, first_rows: rows.slice(0, 5) };
    });
  const lines = (sev: string) =>
    stored.filter((l) => issuesOf(l).some((i) => i.severity === sev)).length;
  const total = (sev: string) =>
    issues.filter((i) => i.severity === sev).reduce((s, i) => s + i.issue_count, 0);
  return {
    import_id: header.id,
    carrier_account_id: header.carrier_account_id,
    revision: header.revision,
    status: header.status,
    promotable: header.status === 'STAGED' && !reasons.length,
    blocking_reasons: reasons,
    lines: {
      declared: header.line_count,
      stored: stored.length,
      valid: status('VALID'),
      warning: status('WARNING'),
      error: status('ERROR'),
      blank_rows_skipped: blank,
      accounted,
    },
    batches: {
      total: records.length,
      matched: control('MATCHED'),
      mismatch: control('MISMATCH'),
      unverifiable: control('UNVERIFIABLE'),
    },
    blocking: { line_count: lines('BLOCKING'), issue_count: total('BLOCKING') },
    non_blocking: { line_count: lines('WARNING'), issue_count: total('WARNING') },
    issues,
  };
}

const ROWS = Number(process.env.IMP02_ORACLE_ROWS ?? 6);

/** A tiny template v1 file: 1-ROWS (6) lines, 1-3 batches, 2 waybills, amounts 0/1, varied issues. */
export function tinyFile(next: () => number) {
  const pick = <T>(xs: readonly T[]) => xs[Math.floor(next() * xs.length)];
  const refs = ['A', 'B', 'C'].slice(0, 1 + Math.floor(next() * 3));
  const declared = new Map(refs.map((r) => [r, [pick(['0', '1', '2', '']), pick(['0', '1', ''])]]));
  const out = [HEADER];
  const n = 1 + Math.floor(next() * ROWS);
  for (let i = 0; i < n; i++) {
    if (next() < 0.1) out.push('');
    const ref = next() < 0.07 ? '' : pick(refs);
    const [dc, df] = declared.get(ref) ?? ['0', '0'];
    const c: Record<string, string> = Object.fromEntries(COLUMNS.map((k) => [k, '0']));
    Object.assign(c, {
      waybill: pick(['W1', 'W2', 'W1', 'W2', 'w1', '']),
      source_order_id: '',
      batch_ref: ref,
      reported_on: '2026-11-30',
      cod_vnd: pick(['0', '1', '1', '']),
      fee_base_vnd: pick(['0', '1']),
      charged_weight_g: next() < 0.8 ? '500' : pick(['', 'x']),
      batch_total_cod_vnd: next() < 0.15 ? pick(['0', '1', '']) : dc,
      batch_total_fee_vnd: next() < 0.1 ? pick(['0', '1', '']) : df,
    });
    out.push(COLUMNS.map((k) => c[k]).join(','));
  }
  return out.join('\n');
}

const writerStatus = (l: StoredLineRow) => {
  const list = issuesOf(l);
  return list.some((i) => i.severity === 'BLOCKING') ? 'ERROR' : list.length ? 'WARNING' : 'VALID';
};
const DUP: Issue = { field: 'waybill', code: 'DUPLICATE_WAYBILL', severity: 'WARNING' };
const INCONSISTENT: Issue = {
  field: 'batch_total_cod_vnd',
  code: 'BATCH_TOTAL_INCONSISTENT',
  severity: 'BLOCKING',
};

export type State = { header: StoredHeader; lines: StoredLineRow[] };
/** Stored-state mutations: each keeps the stored values in their domains where it can. */
export const MUTATIONS: Array<(x: State, next: () => number) => void> = [
  (x) => {
    const r = x.header.batches as Rec[];
    if (r.length > 1) r.push(r.shift() as Rec);
  },
  (x, next) => {
    const l = x.lines[Math.floor(next() * x.lines.length)];
    const used = new Set(x.lines.map((y) => y.row_number));
    const options = Array.from({ length: 8 }, (_, i) => i + 1).filter((r) => !used.has(r));
    if (l && options.length) l.row_number = options[Math.floor(next() * options.length)];
  },
  (x, next) => {
    const a = x.lines[Math.floor(next() * x.lines.length)];
    const b = x.lines[Math.floor(next() * x.lines.length)];
    if (a && b) [a.row_number, b.row_number] = [b.row_number, a.row_number];
  },
  (x, next) => {
    const l = x.lines[Math.floor(next() * x.lines.length)];
    if (!l || typeof l.waybill !== 'string' || typeof l.batch_ref !== 'string') return;
    const list = issuesOf(l).filter((i) => i.code !== DUP.code);
    l.issues = has(l, 'waybill', DUP.code) ? list : [...list, DUP];
  },
  (x, next) => {
    const l = x.lines[Math.floor(next() * x.lines.length)];
    if (!l || typeof l.batch_ref !== 'string') return;
    const list = issuesOf(l);
    const without = list.filter(
      (i) => !(i.code === INCONSISTENT.code && i.field === INCONSISTENT.field)
    );
    if (without.length < list.length) l.issues = without;
    else {
      const at = list.findIndex((i) => i.code === DUP.code);
      l.issues =
        at < 0 ? [...list, INCONSISTENT] : [...list.slice(0, at), INCONSISTENT, ...list.slice(at)];
    }
  },
  (x, next) => {
    const l = x.lines[Math.floor(next() * x.lines.length)];
    const r = x.header.batches as Rec[];
    if (!l || typeof l.batch_ref !== 'string' || r.length < 2) return;
    const from = r.find((b) => b.batch_ref === l.batch_ref);
    const to = r.find((b) => b.batch_ref !== l.batch_ref) as Rec;
    if (from) from.line_count -= 1;
    to.line_count += 1;
    l.batch_ref = to.batch_ref;
  },
  (x, next) => {
    const l = x.lines[Math.floor(next() * x.lines.length)];
    if (l && typeof l.waybill === 'string') l.waybill = l.waybill === 'W1' ? 'W2' : 'W1';
  },
  (x, next) => {
    const r = x.header.batches as Rec[];
    const b = r[Math.floor(next() * r.length)];
    if (b) {
      b.line_count += 1;
      x.header.line_count += 1;
    }
  },
  (x) => {
    x.header.line_count += 1;
    x.header.error_line_count += 1;
  },
];

/** Line statuses from their issues, header counts moved by the same amount, header status. */
export function settle(x: State, before: { error: number; warning: number }) {
  for (const l of x.lines) {
    if (Array.isArray(l.issues) && !l.issues.length) l.issues = null;
    l.status = writerStatus(l);
  }
  const n = (s: string) => x.lines.filter((l) => l.status === s).length;
  x.header.error_line_count += n('ERROR') - before.error;
  x.header.warning_line_count += n('WARNING') - before.warning;
  const records = x.header.batches as Rec[];
  for (const r of records) {
    const blocking = x.lines.some((l) => l.batch_ref === r.batch_ref && l.status === 'ERROR');
    if (blocking) r.control_status = 'UNVERIFIABLE';
  }
  const clean =
    x.header.error_line_count === 0 && records.every((r) => r.control_status === 'MATCHED');
  x.header.status = clean ? 'STAGED' : 'BLOCKED';
}
