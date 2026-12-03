// FEAT-IMP-02 D6 (rounds 8-10): the stored import is replayed through the real FEAT-IMP-04 writer.
// Every coupling the writer creates between a stored value and a stored issue (the D6 coupling
// table) is enforced in both directions by one construction: from the stored lines, `replayInput`
// builds the canonical CSV whose cells carry exactly the stored values and the stored issues (a
// blank cell for REQUIRED, an invalid one for INVALID_*, a declared total other than the batch's
// for BATCH_TOTAL_INCONSISTENT, an extra cell for EXTRA_COLUMNS), `validateStatement` (the writer
// itself, imported, not replicated) reads it, and every stored line and batch record must equal
// what the writer derives, field by field, else `StoredValidationError` (500). So the reader
// accepts a stored import only when the writer produced exactly it from that input: no coupling
// can be missed or enforced in one direction only.

import { type BatchTotals, type StatementLine, validateStatement } from './statement-lines';
import { type Anchor, lostRowAnchors } from './statement-validation-anchors';
import { bounded, check, StoredValidationError } from './statement-validation-checks';

/** One stored line as the per-line read returns it (amounts as decimal text, date YYYY-MM-DD). */
export const LINE_FIELDS = [
  'row_number',
  'status',
  'waybill',
  'source_order_id',
  'batch_ref',
  'reported_on',
  'cod_vnd',
  'fee_base_vnd',
  'fee_surcharge_vnd',
  'fee_cod_vnd',
  'fee_insurance_vnd',
  'fee_return_vnd',
  'fee_vat_vnd',
  'fee_total_vnd',
  'charged_weight_g',
  'issues',
] as const;
export type StoredLineRow = Record<(typeof LINE_FIELDS)[number], unknown>;
type Issue = { field: string; code: string; severity: string };
export type ReplayedLine = { row: number; cells: StoredLineRow; issues: Issue[] };
/** A batch record already checked by `batchRecord` (statement-validation-stored.ts). */
export type Rec = Omit<BatchTotals, 'control_status'> & { control_status: string };

/** The template v1 columns in a fixed order (statement-lines.ts:16-26). */
const CSV = [
  'waybill',
  'source_order_id',
  'batch_ref',
  'reported_on',
  'cod_vnd',
  'fee_base_vnd',
  'fee_surcharge_vnd',
  'fee_cod_vnd',
  'fee_insurance_vnd',
  'fee_return_vnd',
  'fee_vat_vnd',
  'charged_weight_g',
  'batch_total_cod_vnd',
  'batch_total_fee_vnd',
] as const;
const DECLARED = {
  batch_total_cod_vnd: 'declared_cod_total_vnd',
  batch_total_fee_vnd: 'declared_fee_total_vnd',
} as const;
/** A cell the writer reads as each value-less issue (statement-lines.ts:94-125). */
const INVALID: Record<string, string> = {
  INVALID_FORMAT: '#',
  INVALID_DATE: '2026-02-30',
  INVALID_AMOUNT: 'x',
  INVALID_WEIGHT: 'x',
};
const LONG_ORDER = 'x'.repeat(129);
const MAX_INT4 = 2 ** 31 - 1;
const ISSUE_KEYS = ['code', 'field', 'severity'];

/** A stored `issues` value: NULL (issue-free) or a non-empty array of exact issue objects. */
function storedIssues(value: unknown): Issue[] {
  if (value === null) return [];
  if (!Array.isArray(value) || !value.length) throw new StoredValidationError();
  return value.map((i) => {
    if (typeof i !== 'object' || i === null || Array.isArray(i)) throw new StoredValidationError();
    const keys = Object.keys(i).sort();
    check(keys.length === 3 && keys.every((k, n) => k === ISSUE_KEYS[n]));
    const { field, code, severity } = i as Record<string, unknown>;
    check(typeof field === 'string' && typeof code === 'string' && typeof severity === 'string');
    return { field, code, severity } as Issue;
  });
}

/** The stored lines in row order: row numbers 1 to 2^31 - 1, strictly ascending (unique). */
export function replayedLines(rows: StoredLineRow[]): ReplayedLine[] {
  const lines = rows
    .map((cells) => ({
      row: bounded(cells.row_number, MAX_INT4),
      cells,
      issues: storedIssues(cells.issues),
    }))
    .sort((a, b) => a.row - b.row);
  lines.forEach((l, i) => check(l.row >= 1 && (!i || l.row > lines[i - 1].row)));
  return lines;
}

const has = (l: ReplayedLine, field: string, code: string) =>
  l.issues.some((i) => i.field === field && i.code === code);

/** The cell that makes the writer store exactly this line's value and issues for `column`. */
function cell(l: ReplayedLine, column: (typeof CSV)[number], batch: Rec | undefined): string {
  if (column === 'batch_total_cod_vnd' || column === 'batch_total_fee_vnd') {
    if (has(l, column, 'INVALID_AMOUNT')) return INVALID.INVALID_AMOUNT;
    if (has(l, column, 'REQUIRED')) return '';
    const declared = batch ? batch[DECLARED[column]] : null;
    // Any other declared value: `BATCH_TOTAL_INCONSISTENT` against the batch's (statement-lines.ts:185).
    if (has(l, column, 'BATCH_TOTAL_INCONSISTENT') || declared === null) {
      return String(declared === null || declared === 0 ? 1 : declared - 1);
    }
    return String(declared);
  }
  const value = l.cells[column];
  if (typeof value === 'string') return value;
  if (typeof value === 'number') return String(value);
  if (value !== null) throw new StoredValidationError();
  if (column === 'source_order_id') return has(l, column, 'INVALID_FORMAT') ? LONG_ORDER : '';
  const code = Object.keys(INVALID).find((c) => has(l, column, c));
  return code ? INVALID[code] : '';
}

const quote = (s: string) => `"${s.replaceAll('"', '""')}"`;

/**
 * The canonical input of the stored lines (row order). Each anchor (a lost row the stored lines
 * need, `lostRowAnchors` in statement-validation-anchors.ts; round 11: every lost row of a batch)
 * is inserted at its row number: it declares its batch's recorded totals and carries its waybill
 * (none for a row no flag needs); anchors are not compared. So the
 * input holds at most the declared lines. `rowGaps` adds the blank records that reproduce the
 * stored row numbers (property-test witness).
 */
export function replayInput(
  lines: ReplayedLine[],
  records: Map<string, Rec>,
  anchors: readonly Anchor[] = [],
  rowGaps = false
) {
  const out = [CSV.join(',')];
  const origin: Array<number | null> = [];
  let last = 0;
  const at = (row: number) => {
    if (rowGaps) for (let r = last + 1; r < row; r++) out.push('');
    last = row;
  };
  const anchor = (a: Anchor) => {
    const b = records.get(a.batch);
    if (!b) throw new StoredValidationError();
    const declared = (d: number | null) => (d === null ? '' : String(d));
    const cells: Record<string, string> = { waybill: a.waybill, batch_ref: b.batch_ref };
    cells.batch_total_cod_vnd = declared(b.declared_cod_total_vnd);
    cells.batch_total_fee_vnd = declared(b.declared_fee_total_vnd);
    at(a.row);
    out.push(CSV.map((c) => quote(cells[c] ?? '')).join(','));
    origin.push(null);
  };
  let a = 0;
  lines.forEach((l, k) => {
    while (a < anchors.length && anchors[a].row < l.row) anchor(anchors[a++]);
    const ref = typeof l.cells.batch_ref === 'string' ? l.cells.batch_ref : null;
    const batch = ref === null ? undefined : records.get(ref);
    at(l.row);
    const cells = CSV.map((c) => quote(cell(l, c, batch)));
    out.push(cells.join(',') + (has(l, 'row_structure', 'EXTRA_COLUMNS') ? `,${quote('x')}` : ''));
    origin.push(k);
  });
  while (a < anchors.length) anchor(anchors[a++]);
  return { csv: out.join('\n'), origin };
}

const text = (n: number | null) => (n === null ? null : String(n));

/** A stored line equals the writer's line in every stored column (row numbers checked apart). */
function sameLine(stored: ReplayedLine, w: StatementLine): boolean {
  const c = stored.cells;
  const expected: Record<string, unknown> = {
    status: w.status,
    waybill: w.waybill,
    source_order_id: w.source_order_id,
    batch_ref: w.batch_ref,
    reported_on: w.reported_on,
    cod_vnd: text(w.cod_vnd),
    ...Object.fromEntries(Object.entries(w.fees).map(([k, v]) => [k, text(v)])),
    fee_total_vnd: text(w.fee_total_vnd),
    charged_weight_g: w.charged_weight_g,
  };
  if (Object.entries(expected).some(([k, v]) => c[k as keyof StoredLineRow] !== v)) return false;
  return (
    stored.issues.length === w.issues.length &&
    stored.issues.every(
      (i, n) =>
        i.field === w.issues[n].field &&
        i.code === w.issues[n].code &&
        i.severity === w.issues[n].severity
    )
  );
}

const RECORD_KEYS = Object.keys({
  batch_ref: 0,
  cod_total_vnd: 0,
  control_status: 0,
  declared_cod_total_vnd: 0,
  declared_fee_total_vnd: 0,
  fee_total_vnd: 0,
  line_count: 0,
} satisfies Record<keyof BatchTotals, 0>);

/** A stored batch record (raw JSON) equals the writer's record: exactly its seven fields. */
function sameRecord(raw: unknown, w: BatchTotals): boolean {
  const r = raw as Record<string, unknown>;
  const keys = Object.keys(r).sort();
  return (
    keys.length === RECORD_KEYS.length &&
    keys.every((k, i) => k === RECORD_KEYS[i] && r[k] === w[k as keyof BatchTotals])
  );
}

export interface ReplayHeader {
  status: string;
  declared: number;
  errorLines: number;
  warningLines: number;
  records: Rec[];
}

/**
 * D6 round 8: the writer re-run on the canonical input of the stored lines. Every stored line must
 * equal the writer's line. When every declared line is stored, the header (status, error and
 * warning counts) and every batch record (order and all seven fields) must equal the writer's
 * too. When lines are lost (D3), only batches with all their lines stored are compared as records
 * (the others only by their declared totals); the replay adds exactly the lost rows the stored
 * flags and the recorded batch order need (`lostRowAnchors`, else 500), the record order is
 * compared in every case, and `lostLines` (statement-validation-lines.ts) checks the sums and
 * status counts.
 * Returns the batches with lost lines and where every lost row lies (round 11).
 */
export function replayStored(h: ReplayHeader, rawRecords: unknown[], lines: ReplayedLine[]) {
  check(lines.length <= h.declared);
  const records = new Map(h.records.map((r) => [r.batch_ref, r]));
  const stored = new Map<string, number>();
  for (const l of lines) {
    const ref = l.cells.batch_ref;
    if (ref === null) continue;
    // A stored line with a reference always has its batch record (statement-lines.ts:169-180).
    check(typeof ref === 'string' && records.has(ref));
    stored.set(ref as string, (stored.get(ref as string) ?? 0) + 1);
  }
  const full = lines.length === h.declared;
  const anchored = new Set<string>();
  for (const r of h.records) {
    const n = stored.get(r.batch_ref) ?? 0;
    check(n <= r.line_count);
    if (n < r.line_count) anchored.add(r.batch_ref);
  }
  check(!full || anchored.size === 0);
  if (!lines.length) return { anchored, lost: [] as Anchor[] };
  const lost = lostRowAnchors(lines, h.records, h.declared - lines.length);
  // A lost line without a batch affects no stored line: it is placed, not replayed.
  const anchors = lost.filter((a) => a.batch !== '');
  const { csv, origin } = replayInput(lines, records, anchors);
  let out: ReturnType<typeof validateStatement>;
  try {
    out = validateStatement(csv);
  } catch {
    throw new StoredValidationError();
  }
  check(out.lines.length === origin.length);
  out.lines.forEach((w, i) => {
    const k = origin[i];
    if (k !== null) check(sameLine(lines[k], w));
  });
  const raw = new Map(h.records.map((r, i) => [r.batch_ref, rawRecords[i]]));
  for (const b of out.batches) {
    if (!anchored.has(b.batch_ref)) check(sameRecord(raw.get(b.batch_ref), b));
    // A batch with lost lines still declares its recorded totals, first line lost or not.
    const r = records.get(b.batch_ref);
    check(
      !!r &&
        b.declared_cod_total_vnd === r.declared_cod_total_vnd &&
        b.declared_fee_total_vnd === r.declared_fee_total_vnd
    );
  }
  // Every batch occurs in the replay (a batch with every line lost through its first-row anchor),
  // so the writer's record order must be the recorded one, lines lost or not (round 9).
  check(out.batches.length === h.records.length);
  out.batches.forEach((b, i) => check(b.batch_ref === h.records[i].batch_ref));
  if (full) {
    const n = (s: string) => out.lines.filter((l) => l.status === s).length;
    check(
      out.status === h.status && n('ERROR') === h.errorLines && n('WARNING') === h.warningLines
    );
  }
  return { anchored, lost };
}
