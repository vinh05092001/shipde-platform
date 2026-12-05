import type { CarrierStatementValidation } from '@shipde/contracts';
import { isObject, isUuid } from '../claim-policies/claim-policies-api';

type Json = Record<string, unknown>;
type Group = CarrierStatementValidation['issues'][number];
type Reason = CarrierStatementValidation['blocking_reasons'][number];

const FIRST_ROWS = 5;
const FIELD = /^[a-z][a-z0-9_]{0,63}$/;
const CODE = /^[A-Z][A-Z0-9_]{0,63}$/;
const KEYS =
  'import_id carrier_account_id revision status promotable blocking_reasons lines batches blocking non_blocking issues'.split(
    ' '
  );
const LINE_KEYS = 'declared stored valid warning error blank_rows_skipped accounted'.split(' ');
const BATCH_KEYS = ['total', 'matched', 'mismatch', 'unverifiable'];
const TALLY_KEYS = ['line_count', 'issue_count'];
const GROUP_KEYS = ['severity', 'field', 'code', 'issue_count', 'line_count', 'first_rows'];

const closed = (v: Json, keys: readonly string[]) =>
  Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k));
const isCount = (v: unknown, min = 0): v is number =>
  Number.isSafeInteger(v) && (v as number) >= min;
const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);

/** One closed issue group: 1 to 5 ascending first rows, exactly min(line_count, 5) of them. */
function isGroup(v: unknown): v is Group {
  if (!isObject(v) || !closed(v, GROUP_KEYS)) return false;
  const rows = v.first_rows;
  return (
    (v.severity === 'BLOCKING' || v.severity === 'WARNING') &&
    typeof v.field === 'string' &&
    FIELD.test(v.field) &&
    typeof v.code === 'string' &&
    CODE.test(v.code) &&
    isCount(v.line_count, 1) &&
    isCount(v.issue_count, v.line_count) &&
    Array.isArray(rows) &&
    rows.length === Math.min(v.line_count, FIRST_ROWS) &&
    rows.every((r, i) => isCount(r, 1) && (i === 0 || r > rows[i - 1]))
  );
}

const isTally = (v: unknown): v is { line_count: number; issue_count: number } =>
  isObject(v) && closed(v, TALLY_KEYS) && isCount(v.line_count) && isCount(v.issue_count);

/** The blocking reasons A1 derives from these counts, in its order (D4). */
function reasonsOf(r: CarrierStatementValidation): Reason[] {
  const reasons: Reason[] = [];
  if (r.lines.error > 0) reasons.push('LINE_ERRORS');
  if (r.batches.mismatch > 0) reasons.push('BATCH_MISMATCH');
  if (r.batches.unverifiable > 0) reasons.push('BATCH_UNVERIFIABLE');
  if (!r.lines.accounted) reasons.push('LINES_UNACCOUNTED');
  return reasons;
}

/** Whether a shaped report holds together: every count the panel shows agrees with the others. */
function isCoherent(r: CarrierStatementValidation): boolean {
  const { lines, batches, issues } = r;
  const expected = reasonsOf(r);
  const blocking = issues.filter((g) => g.severity === 'BLOCKING');
  const warning = issues.filter((g) => g.severity === 'WARNING');
  return (
    expected.length === r.blocking_reasons.length &&
    expected.every((reason, i) => r.blocking_reasons[i] === reason) &&
    r.promotable === (r.status === 'STAGED' && expected.length === 0) &&
    // A1 D3/D6: a STAGED import has every batch MATCHED and no error line unless lines are lost;
    // a BLOCKED one always has a reason.
    (r.status === 'STAGED'
      ? batches.mismatch + batches.unverifiable === 0 && (lines.error === 0 || !lines.accounted)
      : expected.length > 0) &&
    lines.valid + lines.warning + lines.error === lines.stored &&
    batches.matched + batches.mismatch + batches.unverifiable === batches.total &&
    issues.every((g, i) => g.severity === 'BLOCKING' || i >= blocking.length) &&
    sum(blocking.map((g) => g.issue_count)) === r.blocking.issue_count &&
    sum(warning.map((g) => g.issue_count)) === r.non_blocking.issue_count &&
    blocking.every((g) => g.line_count <= r.blocking.line_count) &&
    warning.every((g) => g.line_count <= r.non_blocking.line_count)
  );
}

/**
 * D15: the A1 report of import `importId`, or null. The body must be exactly `{data, meta}` with a
 * closed, coherent `CarrierStatementValidation`; anything the panel cannot fully explain is no answer.
 */
export function decodeValidation(
  body: unknown,
  importId: string
): CarrierStatementValidation | null {
  if (!isObject(body) || !closed(body, ['data', 'meta']) || !isObject(body.meta)) return null;
  const v = body.data;
  if (!isObject(v) || !closed(v, KEYS) || v.import_id !== importId) return null;
  const { lines, batches } = v;
  const shaped =
    isUuid(v.import_id) &&
    isUuid(v.carrier_account_id) &&
    isCount(v.revision, 1) &&
    (v.status === 'STAGED' || v.status === 'BLOCKED') &&
    typeof v.promotable === 'boolean' &&
    Array.isArray(v.blocking_reasons) &&
    isObject(lines) &&
    closed(lines, LINE_KEYS) &&
    isCount(lines.declared, 1) &&
    ['stored', 'valid', 'warning', 'error', 'blank_rows_skipped'].every((k) => isCount(lines[k])) &&
    typeof lines.accounted === 'boolean' &&
    isObject(batches) &&
    closed(batches, BATCH_KEYS) &&
    BATCH_KEYS.every((k) => isCount(batches[k])) &&
    isTally(v.blocking) &&
    isTally(v.non_blocking) &&
    Array.isArray(v.issues) &&
    v.issues.every(isGroup);
  if (!shaped) return null;
  const report = v as unknown as CarrierStatementValidation;
  return isCoherent(report) ? report : null;
}
