import type { Prisma, ShipmentStatusEnum } from '@prisma/client';
import type { ExpectedReturn } from '@shipde/contracts';

/** D2: canonical statuses that put a shipment on its way back to the shop. */
export const EXPECTED_STATUSES: ShipmentStatusEnum[] = ['RETURNING', 'RETURNED'];

export const EXPECTED_SELECT = {
  id: true,
  order_id: true,
  order_code: true,
  carrier_code: true,
  tracking_code: true,
  current_status: true,
  warehouse_id: true,
  branch_id: true,
  return_record: { select: { id: true, merchant_id: true, expected_return_at: true } },
  // D3: the earliest RETURNING scan, read only through this shop's own shipment.
  events: {
    where: { normalized_status: 'RETURNING' },
    orderBy: [{ occurred_at: 'asc' }, { id: 'asc' }],
    take: 1,
    select: { occurred_at: true },
  },
} satisfies Prisma.ShipmentSelect;

export type ExpectedRow = Prisma.ShipmentGetPayload<{ select: typeof EXPECTED_SELECT }>;

/** D2 queue order: oldest shipment first, then id, so paging is total and stable. */
export const EXPECTED_ORDER = [{ created_at: 'asc' as const }, { id: 'asc' as const }];

/**
 * D2/D6: the shop's expected-but-not-received returns. A return record counts as received only when
 * it belongs to this shop; the shipment itself is pinned to the session tenant.
 */
export function expectedWhere(
  merchant_id: string,
  scope: Prisma.ShipmentWhereInput
): Prisma.ShipmentWhereInput {
  return {
    AND: [
      { merchant_id },
      { current_status: { in: EXPECTED_STATUSES } },
      { NOT: { return_record: { is: { merchant_id, received_at: { not: null } } } } },
      scope,
    ],
  };
}

/** D3: one queue row. Raw payloads, recipient data and money are never returned. */
export function expectedItem(row: ExpectedRow, merchant_id: string): ExpectedReturn {
  // A return record of another shop never describes this shop's parcel.
  const record = row.return_record?.merchant_id === merchant_id ? row.return_record : null;
  const since = row.events[0]?.occurred_at ?? null;
  return {
    shipment_id: row.id,
    order_id: row.order_id,
    order_code: row.order_code,
    carrier_code: row.carrier_code,
    tracking_code: row.tracking_code,
    current_status: row.current_status as ExpectedReturn['current_status'],
    warehouse_id: row.warehouse_id,
    branch_id: row.branch_id,
    returning_since: since ? since.toISOString() : null,
    return_record_id: record?.id ?? null,
    expected_return_at: record?.expected_return_at?.toISOString() ?? null,
  };
}
