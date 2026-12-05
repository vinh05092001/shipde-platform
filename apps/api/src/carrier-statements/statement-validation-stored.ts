import type { CarrierStatementValidation } from '@shipde/contracts';
import { UUID } from './statement-input';
import { type BatchTotals, FEE_COLUMNS } from './statement-lines';
import {
  bounded,
  check,
  count,
  nullableCount,
  oneOf,
  StoredValidationError,
  text,
} from './statement-validation-checks';
import {
  type ControlStatus,
  declaredTotalMissing,
  derivedBatches,
  type LineShapeRow,
  storedShapes,
  writerControlStatus,
  writerImportStatus,
} from './statement-validation-derive';
import { lostLines, pinAggregates } from './statement-validation-lines';
import { replayedLines, replayStored, type StoredLineRow } from './statement-validation-replay';

export { StoredValidationError } from './statement-validation-checks';

// FEAT-IMP-02 D6: the stored values the validation report reads and the domain each must be in.

/** At most this many row numbers are listed per issue group; the counts are always complete. */
export const FIRST_ROWS = 5;

export type Severity = CarrierStatementValidation['issues'][number]['severity'];
export type { ControlStatus };
export const SEVERITIES: readonly Severity[] = ['BLOCKING', 'WARNING'];
const CONTROL: readonly ControlStatus[] = ['MATCHED', 'MISMATCH', 'UNVERIFIABLE'];
const STATUSES = ['STAGED', 'BLOCKED'] as const;

// The writer's exact domains (FEAT-IMP-04 `statement-lines.ts` does not export them, so they are
// copied with their source line and pinned by the boundary tests in statement-validation-domain).
/** statement-lines.ts:33 — the batch reference format; the writer stores anything else as NULL. */
const BATCH_REF = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,63}$/;
/** statement-lines.ts:29 — a line amount is 1 to 10 digits. */
const MAX_LINE_VND = 9_999_999_999;
/** imports.parser.ts:3 — at most 50 000 CSV records including the header row. */
const MAX_LINES = 49_999;
/** schema.prisma — `revision` and `row_number` are INT4 columns. */
const MAX_INT4 = 2 ** 31 - 1;
const DECLARED = ['batch_total_cod_vnd', 'batch_total_fee_vnd'];
const AMOUNTS = ['cod_vnd', ...FEE_COLUMNS, ...DECLARED];
/**
 * statement-lines.ts:82-141, 186, 199 — every (code, field) pair the writer emits, with the one
 * severity of each code. `charged_weight_g` is read only when present, so it is never REQUIRED.
 */
export const ISSUES: Record<string, { severity: Severity; fields: readonly string[] }> = {
  REQUIRED: { severity: 'BLOCKING', fields: ['waybill', 'batch_ref', 'reported_on', ...AMOUNTS] },
  INVALID_FORMAT: { severity: 'BLOCKING', fields: ['waybill', 'batch_ref', 'source_order_id'] },
  INVALID_DATE: { severity: 'BLOCKING', fields: ['reported_on'] },
  INVALID_AMOUNT: { severity: 'BLOCKING', fields: AMOUNTS },
  INVALID_WEIGHT: { severity: 'BLOCKING', fields: ['charged_weight_g'] },
  EXTRA_COLUMNS: { severity: 'BLOCKING', fields: ['row_structure'] },
  BATCH_TOTAL_INCONSISTENT: { severity: 'BLOCKING', fields: DECLARED },
  DATA_INCOMPLETE: { severity: 'WARNING', fields: ['charged_weight_g'] },
  DUPLICATE_WAYBILL: { severity: 'WARNING', fields: ['waybill'] },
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
  blocking_lines: unknown;
  warning_lines: unknown;
  min_row: unknown;
  max_row: unknown;
  malformed_issues: unknown;
  missing_batch_ref: unknown;
  amount_out_of_domain: unknown;
  fee_total_not_derived: unknown;
  amount_null_unflagged: unknown;
}

export type { LineShapeRow } from './statement-validation-derive';
export type { StoredLineRow } from './statement-validation-replay';

/**
 * The stored lines of one batch reference (ERROR lines without a batch reference are not listed):
 * how many, how many carry a blocking issue, and their COD and fee sums (NULL amounts as 0).
 */
export interface BatchLineRow {
  batch_ref: unknown;
  line_count: unknown;
  blocking_lines: unknown;
  cod_total_vnd: unknown;
  fee_total_vnd: unknown;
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

/** A stored batch reference: exactly what statement-lines.ts:33 lets through. */
function batchRef(value: unknown): string {
  if (!BATCH_REF.test(text(value))) throw new StoredValidationError();
  return value as string;
}

/** The seven fields FEAT-IMP-04 writes per batch record (`BatchTotals`), no more and no fewer. */
const BATCH_RECORD_KEYS: readonly string[] = Object.keys({
  batch_ref: 0,
  line_count: 0,
  cod_total_vnd: 0,
  fee_total_vnd: 0,
  declared_cod_total_vnd: 0,
  declared_fee_total_vnd: 0,
  control_status: 0,
} satisfies Record<keyof BatchTotals, 0>);

/**
 * One stored batch record exactly as FEAT-IMP-04 writes it (`BatchTotals`): exactly its seven keys
 * (an extra key fails closed whether or not a line is lost, round 11), every field present
 * with its stored type, a reference in the writer's format, 1 to MAX_LINES lines, totals no larger
 * than that many line amounts (six per fee total), declared totals a safe integer or null (blank),
 * and a MATCHED or MISMATCH status exactly the one the writer derives from the record alone
 * (`writerControlStatus`; a null declared total always comes with a blocking line, so it is only
 * ever UNVERIFIABLE). UNVERIFIABLE is re-derived from the lines (`derivedBatches`). Anything else
 * is not guessed (D6).
 */
function batchRecord(value: unknown) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new StoredValidationError();
  }
  const r = value as Record<string, unknown>;
  // Exactly the writer's seven fields, on every path: a lost line cannot add a key (round 11).
  check(Object.keys(r).length === BATCH_RECORD_KEYS.length);
  check(Object.keys(r).every((k) => BATCH_RECORD_KEYS.includes(k)));
  // A missing field reads as undefined, which every reader below rejects (only null is nullable).
  const record = {
    batch_ref: batchRef(r.batch_ref),
    line_count: bounded(r.line_count, MAX_LINES),
    cod_total_vnd: count(r.cod_total_vnd),
    fee_total_vnd: count(r.fee_total_vnd),
    declared_cod_total_vnd: nullableCount(r.declared_cod_total_vnd),
    declared_fee_total_vnd: nullableCount(r.declared_fee_total_vnd),
    control_status: oneOf(r.control_status, CONTROL),
  };
  check(record.line_count >= 1 && record.cod_total_vnd <= record.line_count * MAX_LINE_VND);
  check(record.fee_total_vnd <= record.line_count * FEE_COLUMNS.length * MAX_LINE_VND);
  if (record.control_status !== 'UNVERIFIABLE') {
    const blocking = declaredTotalMissing(record);
    check(writerControlStatus({ ...record, blocking }) === record.control_status);
  }
  return record;
}

/**
 * The stored import header (D6): known status, ids, revision >= 1, line_count >= 1, the error and
 * warning counts within it, valid and distinct batch records holding no more lines than the
 * import, and the status FEAT-IMP-04 D6 derives from them (STAGED exactly when no ERROR line and
 * every batch MATCHED). A header that contradicts itself is invalid data, not an unaccounted line.
 */
function storedHeader(h: ValidationHeader) {
  const status = oneOf(h.status, STATUSES);
  const declared = bounded(h.line_count, MAX_LINES);
  const errorLines = count(h.error_line_count);
  const warningLines = count(h.warning_line_count);
  check(UUID.test(text(h.id)) && UUID.test(text(h.carrier_account_id)));
  check(
    bounded(h.revision, MAX_INT4) >= 1 && declared >= 1 && errorLines + warningLines <= declared
  );
  if (!Array.isArray(h.batches)) throw new StoredValidationError();
  const records = h.batches.map(batchRecord);
  check(new Set(records.map((r) => r.batch_ref)).size === records.length);
  check(records.reduce((sum, r) => sum + r.line_count, 0) <= declared);
  const control = records.map((r) => r.control_status);
  check(status === writerImportStatus(errorLines, control));
  return { status, declared, errorLines, warningLines, records };
}

/**
 * The line aggregate (D3, D6): every value a count, no line of an unknown status, no malformed
 * issues and no VALID or WARNING line without a batch reference (FEAT-IMP-04 makes a missing
 * reference a blocking line error, so such a line was never written), no line amount outside 0 to
 * 9 999 999 999, no fee total other than the sum of its six fees (null if one is null), no amount
 * null without its REQUIRED or INVALID_AMOUNT issue or flagged but not null (statement-lines.ts:29,
 * :94-106, :114-116), row numbers from 1 (unique per import, so the highest is at least the stored
 * count), and every sub-count within the lines it is taken from.
 */
function storedTally(tally: LineTally | undefined) {
  if (!tally) throw new StoredValidationError();
  const t = {
    stored: bounded(tally.stored, MAX_LINES),
    valid: count(tally.valid),
    warning: count(tally.warning),
    error: count(tally.error),
    blockingLines: count(tally.blocking_lines),
    warningLines: count(tally.warning_lines),
    maxRow: bounded(tally.max_row, MAX_INT4),
    minRow: count(tally.min_row),
  };
  check(count(tally.unknown_status) === 0 && count(tally.malformed_issues) === 0);
  check(count(tally.missing_batch_ref) === 0 && count(tally.amount_out_of_domain) === 0);
  check(count(tally.fee_total_not_derived) === 0 && count(tally.amount_null_unflagged) === 0);
  check(t.minRow >= 1 && t.maxRow >= t.stored);
  check(t.blockingLines <= t.stored && t.warningLines <= t.stored);
  return t;
}

type TallyBounds = { maxRow: number; blockingLines: number; warningLines: number };

/**
 * One issue group (D4, D6): a (code, field) pair FEAT-IMP-04 writes, with that code's severity, at
 * least one line and exactly one issue per line (the writer reads each column once per line), no
 * more lines than carry an issue of that severity, and its first rows ascending, distinct, within
 * the stored rows and exactly min(line_count, FIRST_ROWS) of them.
 */
function issueGroup(row: IssueGroupRow, t: TallyBounds) {
  const severity = oneOf(row.severity, SEVERITIES);
  const code = text(row.code);
  const domain = Object.hasOwn(ISSUES, code) ? ISSUES[code] : undefined;
  check(domain?.severity === severity);
  const rows = row.first_rows;
  if (!Array.isArray(rows)) throw new StoredValidationError();
  const group = {
    severity,
    field: oneOf(text(row.field), domain?.fields ?? []),
    code,
    issue_count: count(row.issue_count),
    line_count: count(row.line_count),
    first_rows: rows.map((r) => count(r)),
  };
  const lines = severity === 'BLOCKING' ? t.blockingLines : t.warningLines;
  check(group.line_count >= 1 && group.line_count <= lines);
  check(group.issue_count === group.line_count);
  check(rows.length === Math.min(group.line_count, FIRST_ROWS));
  group.first_rows.forEach((r, i, all) => check(r >= 1 && r <= t.maxRow && (!i || r > all[i - 1])));
  return group;
}

/**
 * The per-batch line rows (D6): each a reference in the writer's format, distinct, 1 to MAX_LINES
 * lines, at most that many blocking, sums within that many line amounts (six per fee total).
 */
function storedLineBatches(rows: BatchLineRow[]) {
  const lines = rows.map((row) => {
    const n = bounded(row.line_count, MAX_LINES);
    return {
      ref: batchRef(row.batch_ref),
      n,
      blocking: bounded(row.blocking_lines, n),
      cod: bounded(row.cod_total_vnd, n * MAX_LINE_VND),
      fee: bounded(row.fee_total_vnd, n * FEE_COLUMNS.length * MAX_LINE_VND),
    };
  });
  check(lines.every((l) => l.n >= 1) && new Set(lines.map((l) => l.ref)).size === lines.length);
  return lines;
}

export const groupKey = (i: { severity: Severity; field: string; code: string }) =>
  `${SEVERITIES.indexOf(i.severity)}\u0000${i.field}\u0000${i.code}`;

/**
 * D6 in one pass: every stored value the report reads (header, batch records, tally, per-batch
 * line rows, line shapes, issue groups, the stored lines) is checked against its domain, every
 * derived value is re-derived with the writer's rules (`statement-validation-derive.ts`), the
 * stored lines and batch records are replayed through the writer itself and must equal its output
 * (round 8, `statement-validation-replay.ts`: every value-issue coupling, both directions), every
 * aggregate must equal the one computed from the stored lines, and a lost line must be explained
 * by loss (`statement-validation-lines.ts`). The first broken one throws `StoredValidationError`.
 * It runs in full before any accounting is computed, so no domain check can be skipped because
 * the header and the lines already disagree.
 */
export function validateStored(
  header: ValidationHeader,
  tally: LineTally | undefined,
  groups: IssueGroupRow[],
  lineBatches: BatchLineRow[],
  lineShapes: LineShapeRow[],
  storedLines: StoredLineRow[]
) {
  const h = storedHeader(header);
  const t = storedTally(tally);
  const lines = storedLineBatches(lineBatches);
  storedShapes(lineShapes, t);
  derivedBatches(h.records, lines);
  const issues = groups.map((g) => issueGroup(g, t));
  check(new Set(issues.map(groupKey)).size === issues.length);
  const replayed = replayedLines(storedLines);
  const { anchored, lost } = replayStored(h, header.batches as unknown[], replayed);
  pinAggregates(replayed, t, lines, lineShapes, issues);
  if (replayed.length < h.declared) lostLines(h, replayed, anchored);
  // D3 round 11: the gaps below the highest stored row are skipped blank records, except the lost
  // data rows that must lie there (the placement keeps every lost row as high as it can).
  const lostBelow = lost.filter((a) => a.row < t.maxRow).length;
  return { h, t, lines, issues, blankRows: t.maxRow - t.stored - lostBelow };
}
