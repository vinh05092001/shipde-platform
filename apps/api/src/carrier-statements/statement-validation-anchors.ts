// FEAT-IMP-02 D3 under D6 (round 10): which lost rows the stored lines need, and where they lie.
// Three things the writer derives depend on other lines (statement-lines.ts:169-200, :217):
// BATCH_TOTAL_INCONSISTENT (the batch's first line declared other totals), DUPLICATE_WAYBILL (an
// earlier line of the batch had the same waybill) and the order of the batch records (the order
// in which the batches first occur). When the stored lines alone cannot produce them, lost rows
// must: a lost row is one row (one batch, one waybill, one row number). `lostRowAnchors` decides
// exactly whether the missing rows can, and where (else 500); the replay adds those rows only.

import { check } from './statement-validation-checks';
import type { ReplayedLine } from './statement-validation-replay';

/** A lost row the replay re-creates: its row number, batch and waybill ('' for none needed). */
export type Anchor = { row: number; batch: string; waybill: string };
type Dup = { before: number; waybill: string };

const flagged = (l: ReplayedLine, code: string, field?: string) =>
  l.issues.some((i) => i.code === code && (field === undefined || i.field === field));

/**
 * The highest row number at most `v` that neither a stored line nor a placed lost row holds, 0
 * when none (union-find over the taken rows, path-compressed: near-linear in the rows taken).
 */
function freeRows(stored: readonly number[]) {
  const below = new Map<number, number>();
  for (const r of stored) below.set(r, r - 1);
  const highest = (v: number) => {
    const path: number[] = [];
    let r = v;
    while (r >= 1 && below.has(r)) {
      path.push(r);
      r = below.get(r) as number;
    }
    const found = Math.max(r, 0);
    for (const p of path) below.set(p, found);
    return found;
  };
  const take = (r: number) => below.set(r, r - 1);
  return { highest, take };
}

/**
 * The lost rows the stored lines (row order) need, given the batch records in their recorded
 * order and the number of missing rows; fails closed (500) when no choice of lost rows can
 * produce the stored lines and that order. Batch j (records order) is described by its first
 * stored row S (none when all its lines are lost), whether that line is BATCH_TOTAL_INCONSISTENT
 * (I), one deadline per waybill whose first stored line in the batch is a DUPLICATE_WAYBILL (a
 * lost row of the batch with that waybill must lie below it) and its lost lines L (recorded
 * count minus stored). Its first row f is the lowest of S and its lost rows; the writer's order
 * holds exactly when f(1) < f(2) < ... < f(k), and I needs f < S.
 *
 * Exact greedy, batches from last to first, each taking the highest free row numbers it can:
 * - Batch j needs a lost first row exactly when S is not below the bound U = f(j + 1) (or I
 *   holds, U = min(U, S), or it has no stored line). It takes the highest free row below U, which
 *   also serves its earliest-deadline duplicate (any of its duplicates may: their deadlines are
 *   stored rows of the batch, so at least S >= U). Higher is never worse: the batches before it
 *   only need f(j - 1) below it, and any row an earlier batch would use there can be swapped.
 * - Each remaining duplicate, latest deadline first, takes the highest free row below its
 *   deadline: the latest-first rule keeps every row it leaves as low as possible, and an earlier
 *   batch can use any row a later one leaves (its rows only need to exceed f of the batch before
 *   it, which is lower), so giving later batches the higher rows loses nothing (exchange).
 * - It may use at most L lost rows; f(j) then bounds batch j - 1.
 * The rows used by all batches must fit the missing rows. Returns them in row order.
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
  const top = (lines.length ? lines[lines.length - 1].row : 0) + missing + 1;
  const free = freeRows(lines.map((l) => l.row));
  const anchors: Anchor[] = [];
  let bound = top + 1;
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
      const row = free.highest(limit - 1);
      check(row >= 1);
      free.take(row);
      const merged = own.shift();
      anchors.push({ row, batch: ref, waybill: merged ? merged.waybill : '' });
      low = row;
      used += 1;
    }
    for (const d of own.reverse()) {
      const row = free.highest(d.before - 1);
      check(row >= 1);
      free.take(row);
      anchors.push({ row, batch: ref, waybill: d.waybill });
      low = Math.min(low, row);
      used += 1;
    }
    check(used <= lost);
    bound = low;
  }
  check(anchors.length <= missing);
  return anchors.sort((a, b) => a.row - b.row);
}
