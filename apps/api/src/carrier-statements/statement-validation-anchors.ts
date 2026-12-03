// FEAT-IMP-02 D3 under D6 (round 9): which lost rows the stored lines need, and where they lie.
// Only two writer flags depend on an earlier line of the same batch (statement-lines.ts:182-200):
// BATCH_TOTAL_INCONSISTENT (the batch's first line declared other totals) and DUPLICATE_WAYBILL
// (an earlier line had the same waybill). When such a flag sits on the first stored line of its
// batch (or on the first stored occurrence of its waybill), the earlier line must be a lost row.
// A lost row is one row: one batch, one waybill, one row number. So it can be the batch's first
// line and the earlier occurrence of one waybill at once, nothing more, and it needs a free row
// number below the line it explains. `lostRowAnchors` solves that assignment exactly or fails
// closed (500); the replay then adds exactly those rows, never more than are missing.

import { check } from './statement-validation-checks';
import type { ReplayedLine } from './statement-validation-replay';

/** A lost row the replay re-creates: its row number, batch and waybill ('' for none needed). */
export type Anchor = { row: number; batch: string; waybill: string };
type Need = { before: number; batch: string; waybill: string };
type Batch = { first: number; inconsistent: boolean; stored: number; dups: Need[] };

const flagged = (l: ReplayedLine, code: string, field?: string) =>
  l.issues.some((i) => i.code === code && (field === undefined || i.field === field));

/**
 * The lost rows the stored lines (row order) need, given each batch's recorded line count and the
 * number of missing rows. Per batch: one row per waybill whose first stored line is a duplicate,
 * below that line; the batch's first line, below its first stored line, if that line is
 * inconsistent with it (merged into the lowest waybill row, which any such row may serve). The
 * needs of a batch must fit its lost rows, and all of them the missing rows. The free row numbers
 * (not stored) go to the needs in deadline order, lowest first: the earliest-deadline schedule,
 * which meets every deadline whenever any assignment does. Returns the rows in row order.
 */
export function lostRowAnchors(
  lines: ReplayedLine[],
  lineCount: ReadonlyMap<string, number>,
  missing: number
): Anchor[] {
  const batches = new Map<string, Batch>();
  const seen = new Set<string>();
  for (const l of lines) {
    const ref = l.cells.batch_ref;
    if (typeof ref !== 'string') continue;
    let b = batches.get(ref);
    if (!b) {
      b = {
        first: l.row,
        inconsistent: flagged(l, 'BATCH_TOTAL_INCONSISTENT'),
        stored: 0,
        dups: [],
      };
      batches.set(ref, b);
    }
    b.stored += 1;
    const waybill = l.cells.waybill;
    if (typeof waybill !== 'string') continue;
    const key = `${ref}\u0000${waybill}`;
    if (!seen.has(key) && flagged(l, 'DUPLICATE_WAYBILL', 'waybill')) {
      b.dups.push({ before: l.row, batch: ref, waybill });
    }
    seen.add(key);
  }
  const needs: Need[] = [];
  for (const [ref, b] of batches) {
    if (!b.inconsistent && !b.dups.length) continue;
    const lost = (lineCount.get(ref) ?? b.stored) - b.stored;
    check(Math.max(b.dups.length, b.inconsistent ? 1 : 0) <= lost);
    if (!b.dups.length) needs.push({ before: b.first, batch: ref, waybill: '' });
    // The lowest waybill row comes first in the batch, so it can also be its first line.
    else if (b.inconsistent) b.dups[0].before = b.first;
    needs.push(...b.dups);
  }
  check(needs.length <= missing);
  needs.sort((a, b) => a.before - b.before);
  const anchors: Anchor[] = [];
  let row = 1;
  let s = 0;
  for (const n of needs) {
    // The next row number no stored line holds (stored rows ascend).
    while (s < lines.length && lines[s].row < row) s++;
    while (s < lines.length && lines[s].row === row) {
      row++;
      s++;
    }
    check(row < n.before);
    anchors.push({ row, batch: n.batch, waybill: n.waybill });
    row++;
  }
  return anchors;
}
