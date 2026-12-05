import type { ManualMatchQueueItem } from '@shipde/contracts';

/** One queue row as the D10 query returns it (ids as text, the reported date as `YYYY-MM-DD`). */
export interface QueueRow {
  line_id: string;
  row_number: number;
  status: string;
  waybill: string | null;
  source_order_id: string | null;
  batch_ref: string | null;
  reported_on: string | null;
  auto_status: string | null;
  auto_reason: string | null;
  match_id: string | null;
  shipment_id: string | null;
  link_reason: string | null;
  linked_by: string | null;
  linked_at: Date | null;
}

type Item = ManualMatchQueueItem;

/**
 * D12: the closed item shape. The automatic result is null when matching has not run; the active
 * link names its shipment only when `visible` holds it (the caller's order read rule).
 */
export function queueItem(row: QueueRow, visible: ReadonlySet<string>): Item {
  const autoMatch: Item['auto_match'] = row.auto_status
    ? {
        status: row.auto_status as NonNullable<Item['auto_match']>['status'],
        reason: row.auto_reason as NonNullable<Item['auto_match']>['reason'],
      }
    : null;
  const inScope = row.shipment_id !== null && visible.has(row.shipment_id);
  const activeMatch: Item['active_match'] =
    row.match_id && row.link_reason !== null && row.linked_by && row.linked_at
      ? {
          id: row.match_id,
          shipment_id: inScope ? row.shipment_id : null,
          shipment_in_scope: inScope,
          link_reason: row.link_reason,
          linked_by: row.linked_by,
          linked_at: row.linked_at.toISOString(),
        }
      : null;
  return {
    line_id: row.line_id,
    row_number: row.row_number,
    status: row.status as Item['status'],
    waybill: row.waybill,
    source_order_id: row.source_order_id,
    batch_ref: row.batch_ref,
    reported_on: row.reported_on,
    auto_match: autoMatch,
    active_match: activeMatch,
  };
}

/** The shipments named by active links on a page, without repeats. */
export function linkedShipments(rows: readonly QueueRow[]): string[] {
  return [...new Set(rows.flatMap((r) => (r.match_id && r.shipment_id ? [r.shipment_id] : [])))];
}
