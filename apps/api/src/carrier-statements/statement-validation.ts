import type { CarrierStatementValidation } from '@shipde/contracts';
import {
  type BatchLineRow,
  type ControlStatus,
  groupKey,
  type IssueGroupRow,
  type LineShapeRow,
  type LineTally,
  type Severity,
  type StoredLineRow,
  type ValidationHeader,
  validateStored,
} from './statement-validation-stored';

export {
  type BatchLineRow,
  FIRST_ROWS,
  type IssueGroupRow,
  type LineShapeRow,
  type LineTally,
  type StoredLineRow,
  StoredValidationError,
  type ValidationHeader,
  validateStored,
} from './statement-validation-stored';

type Reason = CarrierStatementValidation['blocking_reasons'][number];

/**
 * D3 on checked values only: every batch reference on a stored line has exactly one batch record
 * (its control result) with the same line count, and every batch record has its lines.
 */
function batchesAccounted(
  records: Array<{ batch_ref: string; line_count: number }>,
  lines: Array<{ ref: string; n: number }>
) {
  const byRef = new Map(records.map((r) => [r.batch_ref, r.line_count]));
  return lines.length === byRef.size && lines.every((l) => byRef.get(l.ref) === l.n);
}

/**
 * FEAT-IMP-02 A1: the staging validation report of one carrier statement import (pure).
 * Blocking and non-blocking issues are counted apart; every stored line is accounted for against
 * the counts recorded at import, and a gap in row numbers (blank records the reader skipped) is
 * reported, so no line can disappear silently. Promotable only when STAGED with no blocking reason.
 * Every stored value it reads is checked first, in full (D6, `validateStored`): anything outside
 * its domain fails closed before a single count is compared.
 */
export function buildValidationReport(
  header: ValidationHeader,
  tally: LineTally,
  groups: IssueGroupRow[],
  lineBatches: BatchLineRow[],
  lineShapes: LineShapeRow[],
  storedLines: StoredLineRow[]
): CarrierStatementValidation {
  const {
    h,
    t,
    lines,
    issues: checked,
    blankRows,
  } = validateStored(header, tally, groups, lineBatches, lineShapes, storedLines);
  const control = h.records.map((r) => r.control_status);
  const batchCount = (s: ControlStatus) => control.filter((c) => c === s).length;
  // Every declared line is stored with the recorded status and every batch reference has its
  // control result. (Each line's own status is the one its issues derive: D6, `validateStored`.)
  // Anything else is reported, never smoothed over.
  const accounted =
    t.stored === h.declared &&
    t.valid + t.warning + t.error === t.stored &&
    t.error === h.errorLines &&
    t.warning === h.warningLines &&
    batchesAccounted(h.records, lines);
  // Blocking groups first, then by field and code (code-unit order, locale independent).
  const issues = checked.sort((x, y) => (groupKey(x) < groupKey(y) ? -1 : 1));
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
      blank_rows_skipped: blankRows,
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
