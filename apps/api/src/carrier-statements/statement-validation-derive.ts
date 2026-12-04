// FEAT-IMP-02 D6 (round 7): the derived values FEAT-IMP-04 stores, re-derived with the writer's own
// rules. `statement-lines.ts` computes them inline in `validateStatement` and exports none of them
// (and it is outside this Work Item's paths), so each rule is replicated here exactly, with its
// source lines, and `statement-validation-derive.unit.spec.ts` runs the real writer against it.
// `storedShapes` and `derivedBatches` hold every stored derived value to these rules (D6): any
// difference is `StoredValidationError` (500).

import { bounded, check, flag, oneOf } from './statement-validation-checks';

export type LineStatus = 'VALID' | 'WARNING' | 'ERROR';
export type ControlStatus = 'MATCHED' | 'MISMATCH' | 'UNVERIFIABLE';
export type ImportStatus = 'STAGED' | 'BLOCKED';

/**
 * statement-lines.ts:213-216 — a line is ERROR when it carries a blocking issue, else WARNING when
 * it carries any issue, else VALID.
 */
export function writerLineStatus(line: { blocking: boolean; issued: boolean }): LineStatus {
  return line.blocking ? 'ERROR' : line.issued ? 'WARNING' : 'VALID';
}

export interface BatchFacts {
  /** Some line of the batch carries a blocking issue. */
  blocking: boolean;
  cod_total_vnd: number;
  fee_total_vnd: number;
  declared_cod_total_vnd: number | null;
  declared_fee_total_vnd: number | null;
}

/**
 * statement-lines.ts:178 (every batch starts MATCHED), :202 (any line of the batch carrying a
 * blocking issue makes it UNVERIFIABLE), :209-211 (a batch still MATCHED becomes MISMATCH unless
 * both line sums equal the declared totals).
 */
export function writerControlStatus(b: BatchFacts): ControlStatus {
  let status: ControlStatus = 'MATCHED';
  if (b.blocking) status = 'UNVERIFIABLE';
  const matched =
    b.cod_total_vnd === b.declared_cod_total_vnd && b.fee_total_vnd === b.declared_fee_total_vnd;
  if (status === 'MATCHED' && !matched) status = 'MISMATCH';
  return status;
}

/**
 * statement-lines.ts:94-106, :117, :176-177, :182-191 — a declared total is stored as null only
 * when it was blank or invalid on the batch's first line (`REQUIRED` or `INVALID_AMOUNT`, blocking,
 * on that line); a later line differing from it gets `BATCH_TOTAL_INCONSISTENT` (blocking). So a
 * null declared total always comes with a blocking line in the same batch.
 */
export function declaredTotalMissing(
  b: Pick<BatchFacts, 'declared_cod_total_vnd' | 'declared_fee_total_vnd'>
) {
  return b.declared_cod_total_vnd === null || b.declared_fee_total_vnd === null;
}

/**
 * statement-lines.ts:217-220 — STAGED exactly when no line is an ERROR and every batch is MATCHED.
 */
export function writerImportStatus(
  errorLines: number,
  control: readonly ControlStatus[]
): ImportStatus {
  return errorLines === 0 && control.every((c) => c === 'MATCHED') ? 'STAGED' : 'BLOCKED';
}

const LINE_STATUSES: readonly LineStatus[] = ['VALID', 'WARNING', 'ERROR'];
/** imports.parser.ts:3 — at most 50 000 CSV records including the header row. */
const MAX_LINES = 49_999;

/** The stored lines of one (status, carries a blocking issue, carries any issue) shape. */
export interface LineShapeRow {
  status: unknown;
  blocking: unknown;
  issued: unknown;
  line_count: unknown;
}

type TallyCounts = {
  stored: number;
  valid: number;
  warning: number;
  error: number;
  blockingLines: number;
};

/**
 * Per-line status (D6, round 7): every stored line's status is the one the writer derives from its
 * own issues (`writerLineStatus`), shape by shape, and the shapes add up to the tally of the same
 * snapshot.
 */
export function storedShapes(rows: LineShapeRow[], t: TallyCounts) {
  const shapes = rows.map((r) => ({
    status: oneOf(r.status, LINE_STATUSES),
    blocking: flag(r.blocking),
    issued: flag(r.issued),
    n: bounded(r.line_count, MAX_LINES),
  }));
  const keys = new Set(shapes.map((s) => `${s.status}:${s.blocking}:${s.issued}`));
  check(keys.size === shapes.length);
  for (const s of shapes) {
    check(s.n >= 1 && (s.issued || !s.blocking) && s.status === writerLineStatus(s));
  }
  const sum = (keep: (s: (typeof shapes)[number]) => boolean) =>
    shapes.filter(keep).reduce((total, s) => total + s.n, 0);
  check(sum(() => true) === t.stored && sum((s) => s.blocking) === t.blockingLines);
  check(
    sum((s) => s.status === 'VALID') === t.valid && sum((s) => s.status === 'ERROR') === t.error
  );
  check(sum((s) => s.status === 'WARNING') === t.warning);
}

type StoredBatch = Omit<BatchFacts, 'blocking'> & {
  batch_ref: string;
  line_count: number;
  control_status: ControlStatus;
};
type StoredBatchLines = { ref: string; n: number; blocking: number; cod: number; fee: number };

/**
 * Batch control results re-derived from their stored lines (D6, round 7): a batch with a stored
 * blocking line is UNVERIFIABLE (statement-lines.ts:202; losing other lines cannot change that),
 * and when all its lines are stored the record's totals are their sums (:194-195) and its status
 * is exactly `writerControlStatus` of them. A record whose line count differs from its stored
 * lines, or without lines, is D3 (`LINES_UNACCOUNTED`): its missing lines cannot be derived.
 */
export function derivedBatches(records: StoredBatch[], lines: StoredBatchLines[]) {
  const byRef = new Map(lines.map((l) => [l.ref, l]));
  for (const r of records) {
    const l = byRef.get(r.batch_ref);
    if (!l) continue;
    check(l.blocking === 0 || r.control_status === 'UNVERIFIABLE');
    if (l.n !== r.line_count) continue;
    check(r.cod_total_vnd === l.cod && r.fee_total_vnd === l.fee);
    check(writerControlStatus({ ...r, blocking: l.blocking > 0 }) === r.control_status);
  }
}
