import type { MissingStatementItem } from '@shipde/contracts';
import { MISSING_STATES, type MissingState } from './api';

/**
 * D15: appends a later page to the loaded rows. Offset paging over a live list can repeat a
 * waybill, so one already loaded keeps its first row and is not added again.
 */
export function mergeRows(
  loaded: readonly MissingStatementItem[],
  next: readonly MissingStatementItem[]
): MissingStatementItem[] {
  const seen = new Set(loaded.map((row) => row.shipment_id.toLowerCase()));
  const merged = [...loaded];
  for (const row of next) {
    const id = row.shipment_id.toLowerCase();
    if (seen.has(id)) continue;
    seen.add(id);
    merged.push(row);
  }
  return merged;
}

export interface StateSummary {
  /** Every one of the six states, zero included, in display order. */
  counts: Record<MissingState, number>;
  loaded: number;
  /** True while the server reports more pages: the counts are not complete (D15). */
  partial: boolean;
}

/** D15: counts over the loaded rows only; A2 returns no totals. */
export function summarize(rows: readonly MissingStatementItem[], hasMore: boolean): StateSummary {
  const counts = Object.fromEntries(MISSING_STATES.map((s) => [s, 0])) as Record<
    MissingState,
    number
  >;
  for (const row of rows) counts[row.state] += 1;
  return { counts, loaded: rows.length, partial: hasMore };
}
