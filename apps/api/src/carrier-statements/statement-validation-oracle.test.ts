// FEAT-IMP-02 D3/D6 round 10: the brute-force oracle `statement-validation-oracle.unit.spec.ts`
// compares the validator with. It knows nothing of the validator: it asks the real writer
// (`validateStatement`) whether ANY input whose lines include the stored ones reproduces the
// stored import exactly (the stored lines, the header counts and status, every batch record with
// its order).

import { validateStatement } from './statement-lines';
import { type StoredLineRow, StoredValidationError } from './statement-validation';
import {
  HEADER,
  report,
  type Staged,
  type StoredHeader,
  storedRow,
} from './statement-validation-fixture.test';

export type Issue = { field: string; code: string; severity: string };
export type Rec = Record<string, unknown> & { batch_ref: string; line_count: number };
export const COLUMNS = HEADER.split(',');
const FEES = COLUMNS.filter((c) => c.startsWith('fee_') && c !== 'fee_total_vnd');
const MAX_LINE = 9_999_999_999;
export const MAX_MISSING = 3;

const canon = (v: unknown): string =>
  Array.isArray(v)
    ? `[${v.map(canon).join(',')}]`
    : v !== null && typeof v === 'object'
      ? `{${Object.keys(v)
          .sort()
          .map((k) => `${k}:${canon((v as Record<string, unknown>)[k])}`)
          .join(',')}}`
      : JSON.stringify(v);
export const issuesOf = (l: StoredLineRow) =>
  Array.isArray(l.issues) ? (l.issues as Issue[]) : [];
export const has = (l: StoredLineRow, field: string, code: string) =>
  issuesOf(l).some((i) => i.field === field && i.code === code);

/**
 * The input cells of one stored line: its stored values, and for a NULL value the cell that gives
 * its stored issue. The declared totals are the only cells the stored line does not hold: the
 * batch's recorded ones, or another value when the line is BATCH_TOTAL_INCONSISTENT. If any input
 * makes the writer store this line in this import, this one does (the writer reads each column of
 * a line on its own, statement-lines.ts:82-141), so the oracle loses nothing by fixing it.
 */
function storedCells(l: StoredLineRow, rec: Rec | undefined): string {
  const c: Record<string, string> = {};
  const nulled: Record<string, Array<[string, string]>> = {
    waybill: [['INVALID_FORMAT', '#']],
    source_order_id: [['INVALID_FORMAT', 'x'.repeat(129)]],
    batch_ref: [['INVALID_FORMAT', '#']],
    reported_on: [['INVALID_DATE', '2026-02-30']],
    charged_weight_g: [['INVALID_WEIGHT', 'x']],
  };
  for (const col of COLUMNS) {
    if (col.startsWith('batch_total_')) {
      const recorded =
        rec?.[col === 'batch_total_cod_vnd' ? 'declared_cod_total_vnd' : 'declared_fee_total_vnd'];
      if (has(l, col, 'REQUIRED')) c[col] = '';
      else if (has(l, col, 'INVALID_AMOUNT')) c[col] = 'x';
      else if (has(l, col, 'BATCH_TOTAL_INCONSISTENT'))
        c[col] = String(typeof recorded === 'number' ? recorded + 1 : 1);
      // Outside every batch a declared total is only read for its own format.
      else c[col] = typeof recorded === 'number' ? String(recorded) : rec ? '' : '0';
      continue;
    }
    const v = (l as Record<string, unknown>)[col];
    if (typeof v === 'string' || typeof v === 'number') c[col] = String(v);
    else {
      const codes = nulled[col] ?? [['INVALID_AMOUNT', 'x']];
      c[col] = codes.find(([code]) => has(l, col, code))?.[1] ?? '';
    }
  }
  return (
    COLUMNS.map((k) => c[k]).join(',') + (has(l, 'row_structure', 'EXTRA_COLUMNS') ? ',x' : '')
  );
}

function* combinations(pool: number[], k: number, from = 0): Generator<number[]> {
  if (k === 0) return yield [];
  for (let i = from; i <= pool.length - k; i++) {
    for (const rest of combinations(pool, k - 1, i + 1)) yield [pool[i], ...rest];
  }
}
function* permutations(items: string[]): Generator<string[]> {
  if (items.length <= 1) return yield [...items];
  const done = new Set<string>();
  for (let i = 0; i < items.length; i++) {
    if (done.has(items[i])) continue;
    done.add(items[i]);
    const rest = [...items.slice(0, i), ...items.slice(i + 1)];
    for (const p of permutations(rest)) yield [items[i], ...p];
  }
}
function* product<T>(options: T[][]): Generator<T[]> {
  if (!options.length) return yield [];
  for (const head of options[0])
    for (const tail of product(options.slice(1))) yield [head, ...tail];
}

/**
 * Brute force: every completion of the missing rows (row numbers, batch, waybill, status) run
 * through the writer. Lost lines are never compared, so only their effect on the stored import
 * matters, and a few choices cover every effect: a lost line takes its batch's recorded declared
 * totals (any other value only adds a blocking issue, which an invalid weight gives too), a
 * stored waybill of its batch or a fresh one, non-NULL amounts that carry the batch's recorded
 * totals (a NULL amount only adds 0 and a blocking issue), and a valid, blank (WARNING) or invalid
 * (ERROR) weight. Lines outside every batch record have no batch reference.
 */
export function oracle(header: StoredHeader, stored: StoredLineRow[]): boolean {
  const records = header.batches as Rec[];
  const missing = header.line_count - stored.length;
  if (missing < 0 || missing > MAX_MISSING) throw new Error('outside the oracle range');
  const byRef = new Map(records.map((r) => [r.batch_ref, r]));
  const rows = stored.map((l) => l.row_number as number);
  const maxRow = Math.max(0, ...rows);
  const labels: string[] = [];
  for (const r of records) {
    const n = r.line_count - stored.filter((l) => l.batch_ref === r.batch_ref).length;
    if (n < 0) return false;
    for (let i = 0; i < n; i++) labels.push(r.batch_ref);
  }
  if (labels.length > missing) return false;
  while (labels.length < missing) labels.push('');
  const free: number[] = [];
  for (let r = 1; r <= maxRow + missing; r++) if (!rows.includes(r)) free.push(r);
  const storedText = new Map(
    stored.map((l) => [l.row_number as number, storedCells(l, byRef.get(l.batch_ref as string))])
  );
  const storedCanon = new Map(stored.map((l) => [l.row_number as number, canon(l)]));
  const residual = (ref: string, key: 'cod_vnd' | 'fee_total_vnd', total: unknown) =>
    (total as number) -
    stored.filter((l) => l.batch_ref === ref).reduce((s, l) => s + Number(l[key] ?? 0), 0);
  const recordCanon = canon(records);
  const blankCanon = canon(records.map((r) => ({ ...r, control_status: null })));
  const counts = (lines: ReturnType<typeof validateStatement>['lines'], s: string) =>
    lines.filter((l) => l.status === s).length;

  for (const positions of combinations(free, missing)) {
    for (const order of permutations(labels)) {
      const waybillOptions = order.map((ref, i) => {
        if (!ref) return [''];
        const own = stored.filter((l) => l.batch_ref === ref && typeof l.waybill === 'string');
        return [...new Set(own.map((l) => l.waybill as string)), `F${i}`];
      });
      for (const waybills of product(waybillOptions)) {
        const lost = order.map((ref, i) => {
          const rec = byRef.get(ref);
          const cell: Record<string, string> = Object.fromEntries(COLUMNS.map((c) => [c, '0']));
          Object.assign(cell, {
            waybill: waybills[i],
            source_order_id: '',
            batch_ref: ref,
            reported_on: '2026-11-30',
          });
          cell.charged_weight_g = '500';
          const decl = (v: unknown) => (typeof v === 'number' ? String(v) : '');
          cell.batch_total_cod_vnd = decl(rec?.declared_cod_total_vnd);
          cell.batch_total_fee_vnd = decl(rec?.declared_fee_total_vnd);
          return cell;
        });
        // The batch's lost lines carry what its stored lines do not of its recorded totals.
        let fillable = true;
        for (const r of records) {
          const mine = lost.filter((c) => c.batch_ref === r.batch_ref);
          let cod = residual(r.batch_ref, 'cod_vnd', r.cod_total_vnd);
          let fee = residual(r.batch_ref, 'fee_total_vnd', r.fee_total_vnd);
          if (!Number.isSafeInteger(cod) || !Number.isSafeInteger(fee) || cod < 0 || fee < 0)
            fillable = false;
          for (const c of mine) {
            const take = Math.min(cod, MAX_LINE);
            c.cod_vnd = String(take);
            cod -= take;
            for (const f of FEES) {
              const t = Math.min(fee, MAX_LINE);
              c[f] = String(t);
              fee -= t;
            }
          }
          if (cod || fee) fillable = false;
        }
        if (!fillable) continue;
        const csvFor = (weights: string[]) => {
          const out: string[] = Array.from({ length: Math.max(maxRow, ...positions) }, () => '');
          for (const [row, text] of storedText) out[row - 1] = text;
          positions.forEach((row, i) => {
            const c = { ...lost[i], charged_weight_g: weights[i] };
            out[row - 1] = COLUMNS.map((k) => c[k]).join(',');
          });
          return [HEADER, ...out].join('\n');
        };
        // Weights change only the lost lines' own status, so the rest is checked once first.
        const probe = validateStatement(csvFor(order.map(() => '500')));
        if (probe.lines.length !== header.line_count) continue;
        if (canon(probe.batches.map((b) => ({ ...b, control_status: null }))) !== blankCanon)
          continue;
        const byRow = new Map(probe.lines.map((l) => [l.row_number, l]));
        if (
          ![...storedCanon].every(
            ([row, c]) => byRow.has(row) && canon(storedRow(byRow.get(row)!)) === c
          )
        )
          continue;
        const weightOptions = order.map((ref) => (ref ? ['500', '', 'x'] : ['500']));
        for (const weights of product(weightOptions)) {
          const out = validateStatement(csvFor(weights));
          if (
            out.status === header.status &&
            counts(out.lines, 'ERROR') === header.error_line_count &&
            counts(out.lines, 'WARNING') === header.warning_line_count &&
            canon(out.batches) === recordCanon
          ) {
            return true;
          }
        }
      }
    }
  }
  return false;
}

/** The validator's answer: 200 (the report) or 500 (StoredValidationError). */
export function validator(s: Staged): boolean {
  try {
    report(s);
    return true;
  } catch (e) {
    if (e instanceof StoredValidationError) return false;
    throw e;
  }
}
