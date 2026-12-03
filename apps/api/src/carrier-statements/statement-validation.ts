import type { CarrierStatementValidation } from '@shipde/contracts';

/** At most this many row numbers are listed per issue group; the counts are always complete. */
export const FIRST_ROWS = 5;

type Severity = CarrierStatementValidation['issues'][number]['severity'];
type Reason = CarrierStatementValidation['blocking_reasons'][number];
type ControlStatus = 'MATCHED' | 'MISMATCH' | 'UNVERIFIABLE';
const SEVERITIES: readonly Severity[] = ['BLOCKING', 'WARNING'];
const CONTROL: readonly ControlStatus[] = ['MATCHED', 'MISMATCH', 'UNVERIFIABLE'];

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
  error_with_blocking: unknown;
  warning_with_warning_only: unknown;
  blocking_lines: unknown;
  warning_lines: unknown;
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
  const fields = [
    'batch_ref',
    'line_count',
    'cod_total_vnd',
    'fee_total_vnd',
    'declared_cod_total_vnd',
    'declared_fee_total_vnd',
    'control_status',
  ];
  if (fields.some((f) => !Object.hasOwn(r, f))) throw new StoredValidationError();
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

function issueGroup(row: IssueGroupRow) {
  const rows = row.first_rows;
  if (!Array.isArray(rows) || !rows.length) throw new StoredValidationError();
  return {
    severity: oneOf(row.severity, SEVERITIES),
    field: text(row.field),
    code: text(row.code),
    issue_count: count(row.issue_count),
    line_count: count(row.line_count),
    first_rows: rows.slice(0, FIRST_ROWS).map((r) => {
      if (count(r) < 1) throw new StoredValidationError();
      return r as number;
    }),
  };
}

/**
 * Every batch reference on a stored line has exactly one batch record (its control result) with
 * the same line count, and every batch record has its lines. A record of an incomplete or unknown
 * shape fails closed; a missing or extra record is a line that is not accounted for.
 */
function batchControl(records: unknown, lineBatches: BatchLineRow[]) {
  if (!Array.isArray(records)) throw new StoredValidationError();
  const byRef = new Map<string, number>();
  const control = records.map((b: unknown) => {
    const record = batchRecord(b);
    if (byRef.has(record.batch_ref)) throw new StoredValidationError();
    byRef.set(record.batch_ref, record.line_count);
    return record.control_status;
  });
  const accounted =
    lineBatches.length === byRef.size &&
    lineBatches.every((row) => byRef.get(text(row.batch_ref)) === count(row.line_count));
  return { control, accounted };
}

/**
 * FEAT-IMP-02 A1: the staging validation report of one carrier statement import (pure).
 * Blocking and non-blocking issues are counted apart; every stored line is accounted for against
 * the counts recorded at import, and a gap in row numbers (blank records the reader skipped) is
 * reported, so no line can disappear silently. Promotable only when STAGED with no blocking reason.
 */
export function buildValidationReport(
  header: ValidationHeader,
  tally: LineTally,
  groups: IssueGroupRow[],
  lineBatches: BatchLineRow[]
): CarrierStatementValidation {
  const status = oneOf(header.status, ['STAGED', 'BLOCKED'] as const);
  // D6: a stored line whose issues are not a JSON array has no shape the import wrote.
  if (count(tally.malformed_issues) !== 0) throw new StoredValidationError();
  const { control, accounted: batchesAccounted } = batchControl(header.batches, lineBatches);
  const batchCount = (s: ControlStatus) => control.filter((c) => c === s).length;
  const stored = count(tally.stored);
  const valid = count(tally.valid);
  const warning = count(tally.warning);
  const error = count(tally.error);
  const maxRow = count(tally.max_row);
  const blockingLines = count(tally.blocking_lines);
  // Every declared line is stored with the recorded status, the ERROR lines are exactly the lines
  // that carry a blocking issue, every WARNING line carries a warning and no blocking issue, and
  // every batch reference has its control result. Anything else is reported, never smoothed over.
  const accounted =
    stored === header.line_count &&
    valid + warning + error === stored &&
    error === header.error_line_count &&
    warning === header.warning_line_count &&
    blockingLines === error &&
    count(tally.error_with_blocking) === error &&
    count(tally.warning_with_warning_only) === warning &&
    batchesAccounted;
  const key = (i: { severity: Severity; field: string; code: string }) =>
    `${SEVERITIES.indexOf(i.severity)}\u0000${i.field}\u0000${i.code}`;
  // Blocking groups first, then by field and code (code-unit order, locale independent).
  const issues = groups.map(issueGroup).sort((a, b) => (key(a) < key(b) ? -1 : 1));
  const issueTotal = (s: Severity) =>
    issues.filter((i) => i.severity === s).reduce((sum, i) => sum + i.issue_count, 0);
  const reasons: Reason[] = [];
  if (error > 0) reasons.push('LINE_ERRORS');
  if (batchCount('MISMATCH')) reasons.push('BATCH_MISMATCH');
  if (batchCount('UNVERIFIABLE')) reasons.push('BATCH_UNVERIFIABLE');
  if (!accounted) reasons.push('LINES_UNACCOUNTED');
  return {
    import_id: header.id,
    carrier_account_id: header.carrier_account_id,
    revision: header.revision,
    status,
    promotable: status === 'STAGED' && reasons.length === 0,
    blocking_reasons: reasons,
    lines: {
      declared: header.line_count,
      stored,
      valid,
      warning,
      error,
      blank_rows_skipped: Math.max(0, maxRow - stored),
      accounted,
    },
    batches: {
      total: control.length,
      matched: batchCount('MATCHED'),
      mismatch: batchCount('MISMATCH'),
      unverifiable: batchCount('UNVERIFIABLE'),
    },
    blocking: { line_count: blockingLines, issue_count: issueTotal('BLOCKING') },
    non_blocking: { line_count: count(tally.warning_lines), issue_count: issueTotal('WARNING') },
    issues,
  };
}
