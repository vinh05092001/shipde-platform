// FEAT-IMP-02 D3 under D6 (round 10): which lost rows the stored lines need, and where they lie.
// Three things the writer derives depend on other lines (statement-lines.ts:169-200, :217):
// BATCH_TOTAL_INCONSISTENT (the batch's first line declared other totals), DUPLICATE_WAYBILL (an
// earlier line of the batch had the same waybill) and the order of the batch records (the order
// in which the batches first occur). When the stored lines alone cannot produce them, lost rows
// must: a lost row is one row (one batch, one waybill, one row number). `lostRowAnchors` decides
// exactly whether the missing rows can, and where (else 500); the replay adds those rows only.

import { check } from './statement-validation-checks';
import type { ReplayedLine } from './statement-validation-replay';

/** A lost row: its row number, batch ('' for none) and waybill ('' for none needed). */
export type Anchor = { row: number; batch: string; waybill: string };
type Dup = { before: number; waybill: string };

const flagged = (l: ReplayedLine, code: string, field?: string) =>
  l.issues.some((i) => i.code === code && (field === undefined || i.field === field));

/**
 * The writer's highest row number: `row_number` is an INT4 column (schema.prisma), and nothing
 * tighter is fixed: blank records do not count toward the parser's 50 000 records
 * (imports.parser.ts:34-44) and the upload size is configuration, so a lost row lies in 1..2^31-1.
 */
export const MAX_ROW = 2 ** 31 - 1;

/**
 * The highest row number at most `v` that neither a stored line nor a placed lost row holds, 0
 * when none (union-find over the taken rows, path-compressed: near-linear in the rows taken).
 */
function freeRows(stored: readonly number[]) {
  const below = new Map<number, number>();
  for (const r of stored) below.set(r, r - 1);
  const highest = (v: number) => {
    const path: number[] = [];
    let r = Math.min(v, MAX_ROW);
    while (r >= 1 && below.has(r)) {
      path.push(r);
      r = below.get(r) as number;
    }
    const found = Math.max(r, 0);
    for (const p of path) below.set(p, found);
    return found;
  };
  const take = (r: number) => {
    check(r >= 1);
    below.set(r, r - 1);
    return r;
  };
  return { highest, take };
}

/**
 * Where the missing rows lie (row 1 to MAX_ROW), given the stored lines (row order), the batch
 * records in their recorded order and the number of missing rows; fails closed (500) when no
 * placement can produce the stored lines and that order. Batch j (records order) is described by
 * its first stored row S (none when all its lines are lost), whether that line is
 * BATCH_TOTAL_INCONSISTENT (I), one deadline per waybill whose first stored line in the batch is a
 * DUPLICATE_WAYBILL (a lost row of the batch with that waybill must lie below it) and its lost
 * lines L (recorded count minus stored). The writer's order holds exactly when the lowest rows
 * m(1) < m(2) < ... < m(k) of the batches (stored and lost) ascend, and I needs m < S. Every other
 * lost row of a batch only has to lie above its m (a fresh waybill, the recorded totals).
 *
 * Exact greedy, batches from last to first, each taking the highest free row numbers it can, so
 * that its lowest row, the bound U of the batch before it, is as high as possible:
 * - Batch j needs a lost lowest row exactly when S is not below B = min(U, S if I) (or it has no
 *   stored line). It takes the highest free row below B, which also serves its earliest-deadline
 *   duplicate (every deadline is a stored row of the batch, so at least S >= B).
 * - Each remaining duplicate, latest deadline first, takes the highest free row below its
 *   deadline; then each other lost line of the batch takes the highest free row of all.
 * - It may use at most L rows; its lowest row then bounds batch j - 1.
 * Higher is never worse: an earlier batch's rows only need to exceed the lowest row of the batch
 * before it, so it can use any row a later batch leaves (exchange). Lost lines without a batch
 * take the highest rows left. Returns every placed row in row order (round 11: with the row limit
 * the rows above the stored lines can run out, so every lost row is placed, not only the needed).
 */
export function lostRowAnchors(
  lines: ReplayedLine[],
  records: ReadonlyArray<{ batch_ref: string; line_count: number }>,
  missing: number
): Anchor[] {
  const first = new Map<string, ReplayedLine>();
  const stored = new Map<string, number>();
  const dups = new Map<string, Dup[]>();
  const seen = new Set<string>();
  for (const l of lines) {
    const ref = l.cells.batch_ref;
    if (typeof ref !== 'string') continue;
    if (!first.has(ref)) first.set(ref, l);
    stored.set(ref, (stored.get(ref) ?? 0) + 1);
    const waybill = l.cells.waybill;
    if (typeof waybill !== 'string') continue;
    const key = `${ref}\u0000${waybill}`;
    if (!seen.has(key) && flagged(l, 'DUPLICATE_WAYBILL', 'waybill')) {
      dups.set(ref, [...(dups.get(ref) ?? []), { before: l.row, waybill }]);
    }
    seen.add(key);
  }
  const free = freeRows(lines.map((l) => l.row));
  const anchors: Anchor[] = [];
  const place = (limit: number, batch: string, waybill: string) => {
    const row = free.take(free.highest(limit));
    anchors.push({ row, batch, waybill });
    return row;
  };
  let bound = MAX_ROW + 1;
  for (let j = records.length - 1; j >= 0; j--) {
    const { batch_ref: ref, line_count } = records[j];
    const head = first.get(ref);
    const S = head ? head.row : Number.POSITIVE_INFINITY;
    const lost = line_count - (stored.get(ref) ?? 0);
    const own = [...(dups.get(ref) ?? [])].sort((a, b) => a.before - b.before);
    const inconsistent = !!head && flagged(head, 'BATCH_TOTAL_INCONSISTENT');
    const limit = inconsistent ? Math.min(bound, S) : bound;
    let low = S;
    let used = 0;
    if (!(S < limit)) {
      const merged = own.shift();
      low = place(limit - 1, ref, merged ? merged.waybill : '');
      used += 1;
    }
    for (const d of own.reverse()) {
      low = Math.min(low, place(d.before - 1, ref, d.waybill));
      used += 1;
    }
    check(used <= lost);
    for (; used < lost; used++) low = Math.min(low, place(MAX_ROW, ref, ''));
    bound = low;
  }
  check(anchors.length <= missing);
  for (let n = anchors.length; n < missing; n++) place(MAX_ROW, '', '');
  return anchors.sort((a, b) => a.row - b.row);
}
