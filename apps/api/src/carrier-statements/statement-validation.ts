import type { CarrierStatementValidation } from '@shipde/contracts';
import { UUID } from './statement-input';
import { FEE_COLUMNS } from './statement-lines';

/** At most this many row numbers are listed per issue group; the counts are always complete. */
export const FIRST_ROWS = 5;

type Severity = CarrierStatementValidation['issues'][number]['severity'];
type Reason = CarrierStatementValidation['blocking_reasons'][number];
type ControlStatus = 'MATCHED' | 'MISMATCH' | 'UNVERIFIABLE';
const SEVERITIES: readonly Severity[] = ['BLOCKING', 'WARNING'];
const CONTROL: readonly ControlStatus[] = ['MATCHED', 'MISMATCH', 'UNVERIFIABLE'];
const STATUSES = ['STAGED', 'BLOCKED'] as const;
/** FEAT-IMP-04 D6: the columns an issue can name and the codes each severity can carry. */
const FIELDS: readonly string[] = [
  'row_structure',
  'waybill',
  'batch_ref',
  'reported_on',
  'cod_vnd',
  ...FEE_COLUMNS,
  'batch_total_cod_vnd',
  'batch_total_fee_vnd',
  'charged_weight_g',
  'source_order_id',
];
const CODES: Record<Severity, readonly string[]> = {
  BLOCKING: [
    'REQUIRED',
    'INVALID_FORMAT',
    'INVALID_DATE',
    'INVALID_AMOUNT',
    'INVALID_WEIGHT',
    'EXTRA_COLUMNS',
    'BATCH_TOTAL_INCONSISTENT',
  ],
  WARNING: ['DATA_INCOMPLETE', 'DUPLICATE_WAYBILL'],
};

/** The stored import header the report is built from. */
export interface ValidationHeader {
  id: string;
  carrier_account_id: string;
  revision: number;
  status: string;
  line_count: number;
  error_line_count: number;
  warning_line_count: number;
  batches: unknown;
}

/** One aggregate over every stored line of the import (D3). */
export interface LineTally {
  stored: unknown;
  valid: unknown;
  warning: unknown;
  error: unknown;
  unknown_status: unknown;
  error_with_blocking: unknown;
  warning_with_warning_only: unknown;
  blocking_lines: unknown;
  warning_lines: unknown;
  min_row: unknown;
  max_row: unknown;
  malformed_issues: unknown;
}

/** The stored lines of one batch reference (lines without a batch reference are not listed). */
export interface BatchLineRow {
  batch_ref: unknown;
  line_count: unknown;
}

/** One `(severity, field, code)` group over every stored issue (D4). */
export interface IssueGroupRow {
  severity: unknown;
  field: unknown;
  code: unknown;
  issue_count: unknown;
  line_count: unknown;
  first_rows: unknown;
}

/** Stored data that does not have the shape the import wrote: fail closed (500), never guess. */
export class StoredValidationError extends Error {}

function count(value: unknown): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0) throw new StoredValidationError();
  return value as number;
}

function text(value: unknown): string {
  if (typeof value !== 'string' || !value) throw new StoredValidationError();
  return value;
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[]): T {
  if (!allowed.includes(value as T)) throw new StoredValidationError();
  return value as T;
}

function nullableCount(value: unknown): number | null {
  return value === null ? null : count(value);
}

/**
 * One stored batch record exactly as FEAT-IMP-04 writes it (`BatchTotals`): every field present
 * with its stored type (amounts as non-negative safe-integer JSON numbers, declared totals null
 * when the carrier left them blank), at least one line, and a MATCHED result only when both
 * stored totals equal the declared ones. Anything else is not guessed (D6).
 */
function batchRecord(value: unknown) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new StoredValidationError();
  }
  const r = value as Record<string, unknown>;
  // A missing field reads as undefined, which every reader below rejects (only null is nullable).
  const record = {
    batch_ref: text(r.batch_ref),
    line_count: count(r.line_count),
    cod_total_vnd: count(r.cod_total_vnd),
    fee_total_vnd: count(r.fee_total_vnd),
    declared_cod_total_vnd: nullableCount(r.declared_cod_total_vnd),
    declared_fee_total_vnd: nullableCount(r.declared_fee_total_vnd),
    control_status: oneOf(r.control_status, CONTROL),
  };
  const matched =
    record.cod_total_vnd === record.declared_cod_total_vnd &&
    record.fee_total_vnd === record.declared_fee_total_vnd;
  if (record.line_count < 1 || (record.control_status === 'MATCHED' && !matched)) {
    throw new StoredValidationError();
  }
  return record;
}

/** Fails closed unless `ok`: a stored value outside the domain the import writes (D6). */
function check(ok: boolean): void {
  if (!ok) throw new StoredValidationError();
}

/**
 * The stored import header (D6): known status, ids, revision >= 1, line_count >= 1, the error and
 * warning counts within it, valid and distinct batch records holding no more lines than the
 * import, and the status FEAT-IMP-04 D6 derives from them (STAGED exactly when no ERROR line and
 * every batch MATCHED). A header that contradicts itself is invalid data, not an unaccounted line.
 */
function storedHeader(h: ValidationHeader) {
  const status = oneOf(h.status, STATUSES);
  const declared = count(h.line_count);
  const errorLines = count(h.error_line_count);
  const warningLines = count(h.warning_line_count);
  check(UUID.test(text(h.id)) && UUID.test(text(h.carrier_account_id)));
  check(count(h.revision) >= 1 && declared >= 1 && errorLines + warningLines <= declared);
  if (!Array.isArray(h.batches)) throw new StoredValidationError();
  const records = h.batches.map(batchRecord);
  check(new Set(records.map((r) => r.batch_ref)).size === records.length);
  check(records.reduce((sum, r) => sum + r.line_count, 0) <= declared);
  const clean = errorLines === 0 && records.every((r) => r.control_status === 'MATCHED');
  check((status === 'STAGED') === clean);
  return { status, declared, errorLines, warningLines, records };
}

/**
 * The line aggregate (D3, D6): every value a count, no line of an unknown status and no malformed
 * issues, row numbers from 1 (unique per import, so the highest is at least the stored count), and
 * every sub-count within the lines it is taken from.
 */
function storedTally(tally: LineTally | undefined) {
  if (!tally) throw new StoredValidationError();
  const t = {
    stored: count(tally.stored),
    valid: count(tally.valid),
    warning: count(tally.warning),
    error: count(tally.error),
    errorWithBlocking: count(tally.error_with_blocking),
    warningOnly: count(tally.warning_with_warning_only),
    blockingLines: count(tally.blocking_lines),
    warningLines: count(tally.warning_lines),
    maxRow: count(tally.max_row),
  };
  check(count(tally.unknown_status) === 0 && count(tally.malformed_issues) === 0);
  check(count(tally.min_row) >= 1 && t.maxRow >= t.stored);
  check(t.errorWithBlocking <= t.error && t.warningOnly <= t.warning);
  check(t.blockingLines <= t.stored && t.warningLines <= t.stored);
  return t;
}

/**
 * One issue group (D4, D6): a severity, field and code FEAT-IMP-04 writes (the code belongs to the
 * severity), at least one line and as many issues, and its first rows ascending, distinct, within
 * the stored rows and exactly min(line_count, FIRST_ROWS) of them.
 */
function issueGroup(row: IssueGroupRow, maxRow: number) {
  const severity = oneOf(row.severity, SEVERITIES);
  const rows = row.first_rows;
  if (!Array.isArray(rows)) throw new StoredValidationError();
  const group = {
    severity,
    field: oneOf(text(row.field), FIELDS),
    code: oneOf(text(row.code), CODES[severity]),
    issue_count: count(row.issue_count),
    line_count: count(row.line_count),
    first_rows: rows.map((r) => count(r)),
  };
  check(group.line_count >= 1 && group.issue_count >= group.line_count);
  check(rows.length === Math.min(group.line_count, FIRST_ROWS));
  group.first_rows.forEach((r, i, all) => check(r >= 1 && r <= maxRow && (!i || r > all[i - 1])));
  return group;
}

/**
 * Every batch reference on a stored line has exactly one batch record (its control result) with
 * the same line count, and every batch record has its lines; otherwise a line is not accounted for.
 */
function batchesAccounted(
  records: Array<{ batch_ref: string; line_count: number }>,
  rows: BatchLineRow[]
) {
  const byRef = new Map(records.map((r) => [r.batch_ref, r.line_count]));
  const lines = rows.map((row) => ({ ref: text(row.batch_ref), n: count(row.line_count) }));
  check(lines.every((l) => l.n >= 1) && new Set(lines.map((l) => l.ref)).size === lines.length);
  return lines.length === byRef.size && lines.every((l) => byRef.get(l.ref) === l.n);
}

/**
 * FEAT-IMP-02 A1: the staging validation report of one carrier statement import (pure).
 * Blocking and non-blocking issues are counted apart; every stored line is accounted for against
 * the counts recorded at import, and a gap in row numbers (blank records the reader skipped) is
 * reported, so no line can disappear silently. Promotable only when STAGED with no blocking reason.
 * Every stored value it reads is checked first (D6): anything outside its domain fails closed.
 */
export function buildValidationReport(
  header: ValidationHeader,
  tally: LineTally,
  groups: IssueGroupRow[],
  lineBatches: BatchLineRow[]
): CarrierStatementValidation {
  const h = storedHeader(header);
  const t = storedTally(tally);
  const control = h.records.map((r) => r.control_status);
  const batchCount = (s: ControlStatus) => control.filter((c) => c === s).length;
  // Every declared line is stored with the recorded status, the ERROR lines are exactly the lines
  // that carry a blocking issue, every WARNING line carries a warning and no blocking issue, and
  // every batch reference has its control result. Anything else is reported, never smoothed over.
  const accounted =
    t.stored === h.declared &&
    t.valid + t.warning + t.error === t.stored &&
    t.error === h.errorLines &&
    t.warning === h.warningLines &&
    t.blockingLines === t.error &&
    t.errorWithBlocking === t.error &&
    t.warningOnly === t.warning &&
    batchesAccounted(h.records, lineBatches);
  const key = (i: { severity: Severity; field: string; code: string }) =>
    `${SEVERITIES.indexOf(i.severity)}\u0000${i.field}\u0000${i.code}`;
  // Blocking groups first, then by field and code (code-unit order, locale independent).
  const issues = groups
    .map((g) => issueGroup(g, t.maxRow))
    .sort((a, b) => (key(a) < key(b) ? -1 : 1));
  check(new Set(issues.map(key)).size === issues.length);
  const issueTotal = (s: Severity) =>
    issues.filter((i) => i.severity === s).reduce((sum, i) => sum + i.issue_count, 0);
  const reasons: Reason[] = [];
  if (t.error > 0) reasons.push('LINE_ERRORS');
  if (batchCount('MISMATCH')) reasons.push('BATCH_MISMATCH');
  if (batchCount('UNVERIFIABLE')) reasons.push('BATCH_UNVERIFIABLE');
  if (!accounted) reasons.push('LINES_UNACCOUNTED');
  return {
    import_id: header.id,
    carrier_account_id: header.carrier_account_id,
    revision: header.revision,
    status: h.status,
    promotable: h.status === 'STAGED' && reasons.length === 0,
    blocking_reasons: reasons,
    lines: {
      declared: h.declared,
      stored: t.stored,
      valid: t.valid,
      warning: t.warning,
      error: t.error,
      blank_rows_skipped: t.maxRow - t.stored,
      accounted,
    },
    batches: {
      total: control.length,
      matched: batchCount('MATCHED'),
      mismatch: batchCount('MISMATCH'),
      unverifiable: batchCount('UNVERIFIABLE'),
    },
    blocking: { line_count: t.blockingLines, issue_count: issueTotal('BLOCKING') },
    non_blocking: { line_count: t.warningLines, issue_count: issueTotal('WARNING') },
    issues,
  };
}
