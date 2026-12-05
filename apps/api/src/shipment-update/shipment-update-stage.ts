import type { Prisma } from '@prisma/client';
import { switchStage } from '../carrier-switch/carrier-switch-plan';
import { conflict } from '../shipment-create/shipment-create-audit';
import { currentState, EVENT_ORDER } from '../tracking/tracking-view';

/**
 * FEAT-SHP-05 A2 D9: a created shipment with a `shipments` row can be updated only while the parcel
 * is before pickup, read as the FEAT-SHP-07 switch reads it: the stored status, the status of the
 * latest tracking event and a FEAT-PUP-02 handover. READY_TO_PICK (stored DRAFT or PICKING) passes;
 * any later or final status, or a handover, is 409 before anything is written.
 */
export async function assertBeforePickup(
  tx: Prisma.TransactionClient,
  merchant_id: string,
  shipment_id: string
) {
  const shipment = await tx.shipment.findFirst({
    where: { id: shipment_id, merchant_id },
    select: { id: true, current_status: true },
  });
  // The event table has no tenant column; the join pins the event to this shop's shipment.
  const latest = shipment
    ? await tx.shipmentEvent.findFirst({
        where: { shipment_id: shipment.id, shipment: { merchant_id } },
        orderBy: EVENT_ORDER,
        select: {
          id: true,
          raw_status: true,
          normalized_status: true,
          occurred_at: true,
          received_at: true,
          source: true,
        },
      })
    : null;
  const handover = shipment
    ? await tx.pickupHandoverItem.findFirst({
        where: { shipment_id: shipment.id, merchant_id, outcome: 'HANDED_OVER' },
        select: { id: true },
      })
    : null;
  // A linked row that cannot be read fails closed, like a status after pickup.
  const statuses = shipment
    ? [shipment.current_status, currentState(shipment.current_status, latest ?? undefined).status]
    : [];
  if (switchStage(statuses, handover !== null) !== 'BEFORE_PICKUP')
    conflict(
      'SHIPMENT_NOT_UPDATABLE',
      'Đơn đã được lấy hàng hoặc đã kết thúc, không thể sửa vận đơn',
      'CONTACT_CARRIER'
    );
}
