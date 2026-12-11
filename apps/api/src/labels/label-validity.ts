import type { CarrierCodeEnum, Prisma, ShipmentStatusEnum } from '@prisma/client';
import { redactSensitiveData } from '@shipde/config';
import { isUuid } from '../orders/order-input';
import { EVENT_ORDER, currentState } from '../tracking/tracking-view';

type Tx = Prisma.TransactionClient;

/** D2: why a waybill's label was voided. Equal to the migration CHECK list. */
export const VOID_REASONS = ['SHIPMENT_CANCELLED', 'CARRIER_SWITCHED'] as const;
export type VoidReason = (typeof VOID_REASONS)[number];

/** D3: VALID may be printed; VOID never again; NOT_CREATED has no waybill yet. */
export type LabelStatus = 'VALID' | 'VOID' | 'NOT_CREATED';

export type Waybill = { carrier_code: CarrierCodeEnum; tracking_code: string };

export type LabelValidity = {
  label_status: LabelStatus;
  void_reason: VoidReason | null;
};

/**
 * D3: the label rule (BR-LBL-01). `statuses` are every status the caller knows for the shipment (the
 * stored row and the status /tracking reports); any CANCELLED voids the label. Otherwise a void
 * recorded for the shipment's current waybill (carrier and tracking code) voids it: the label of a
 * switched-away waybill stays void even if that waybill is somehow current again. A materialised
 * DRAFT shipment already has its waybill and is printable before pickup (FEAT-SHP-02 D11).
 * Pure, so FEAT-LBL-01/02 can apply it to rows they already read.
 */
export function labelValidity(
  statuses: readonly ShipmentStatusEnum[],
  waybill: Waybill,
  voids: readonly (Waybill & { reason: string })[]
): LabelValidity {
  if (statuses.includes('CANCELLED'))
    return { label_status: 'VOID', void_reason: 'SHIPMENT_CANCELLED' };
  const match = voids.find(
    (v) => v.carrier_code === waybill.carrier_code && v.tracking_code === waybill.tracking_code
  );
  if (match) {
    // An unrecognised stored reason still voids the label (fail closed).
    const reason = (VOID_REASONS as readonly string[]).includes(match.reason)
      ? (match.reason as VoidReason)
      : 'SHIPMENT_CANCELLED';
    return { label_status: 'VOID', void_reason: reason };
  }
  if (statuses.length === 0 || waybill.tracking_code.trim() === '')
    return { label_status: 'NOT_CREATED', void_reason: null };
  return { label_status: 'VALID', void_reason: null };
}

/**
 * D3: reads the label validity of a shipment of `merchant_id` in the caller's snapshot: the stored
 * status, the status of the latest event (as /tracking reports it) and the voids. Null when the
 * shipment is not this shop's. The caller has already authorised the actor and the shipment's scope.
 */
export async function readLabelValidity(
  tx: Tx,
  merchant_id: string,
  shipment_id: string
): Promise<LabelValidity | null> {
  if (!isUuid(shipment_id)) return null;
  const id = shipment_id.toLowerCase();
  const shipment = await tx.shipment.findFirst({
    where: { id, merchant_id },
    select: { carrier_code: true, tracking_code: true, current_status: true },
  });
  if (!shipment) return null;
  // The event table has no tenant column; the join pins the event to this shop's shipment.
  const latest = await tx.shipmentEvent.findFirst({
    where: { shipment_id: id, shipment: { merchant_id } },
    orderBy: EVENT_ORDER,
    select: {
      id: true,
      raw_status: true,
      normalized_status: true,
      occurred_at: true,
      received_at: true,
      source: true,
    },
  });
  const voids = await readLabelVoids(tx, merchant_id, id);
  const tracked = currentState(shipment.current_status, latest ?? undefined).status;
  return labelValidity([shipment.current_status, tracked], shipment, voids);
}

/** D3/D8: every void recorded for a shipment of `merchant_id`; `shipment_id` is a validated id. */
export function readLabelVoids(tx: Tx, merchant_id: string, shipment_id: string) {
  return tx.shipmentLabelVoid.findMany({
    where: { merchant_id, shipment_id },
    select: { carrier_code: true, tracking_code: true, reason: true },
  });
}

/**
 * D2: marks the shipment's current waybill void, in the caller's transaction, before the shipment
 * leaves it (switch) or as it is cancelled. Idempotent: the unique (shipment, carrier, tracking code)
 * keeps one void per waybill, and only the first one writes the SHIPMENT_LABEL_VOIDED audit row.
 * The audit holds ids and the reason; no tracking code, and the correlation id only when a UUID.
 */
export async function voidLabel(
  tx: Tx,
  input: {
    merchant_id: string;
    shipment_id: string;
    reason: VoidReason;
    user_id: string;
    correlation_id: string;
  }
): Promise<boolean> {
  const { merchant_id, shipment_id, reason, user_id } = input;
  if (!isUuid(shipment_id)) return false;
  const waybill = await tx.shipment.findFirst({
    where: { id: shipment_id, merchant_id },
    select: { carrier_code: true, tracking_code: true },
  });
  if (!waybill) return false;
  const written = await tx.shipmentLabelVoid.createManyAndReturn({
    data: [{ merchant_id, shipment_id, ...waybill, reason, voided_by: user_id }],
    skipDuplicates: true,
    select: { id: true },
  });
  if (written.length !== 1) return false;
  const cid = input.correlation_id;
  await tx.auditLog.create({
    data: {
      merchant_id,
      user_id,
      actor: user_id,
      action: 'SHIPMENT_LABEL_VOIDED',
      entity_type: 'Shipment',
      entity_id: shipment_id,
      new_value: redactSensitiveData({
        correlation_id: isUuid(cid) ? cid.toLowerCase() : null,
        label_void_id: written[0].id,
        reason,
      }) as Prisma.InputJsonObject,
    },
  });
  return true;
}
