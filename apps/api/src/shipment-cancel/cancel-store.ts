import type {
  CarrierCodeEnum,
  Prisma,
  ShipmentCancelRequest,
  ShipmentStatusEnum,
} from '@prisma/client';
import { redactSensitiveData } from '@shipde/config';
import { CanonicalApiException } from '../auth/auth.service';
import { clientReference } from '../shipment-create/shipment-create-policy';
import { voidLabel } from '../labels/label-validity';
import { isUuid } from '../orders/order-input';
import type { ActorContext } from '../rbac/rbac.dto';
import { EVENT_ORDER, currentState } from '../tracking/tracking-view';
import {
  CARRIER_CALL_LIMIT_MS,
  type CancelOutcome,
  type CarrierCancelRequest,
  type FailureCode,
} from './cancel-gateway';
import { CANCELLABLE, NEXT_ACTION, OPEN_STATUSES, type CancelStatus } from './cancel-input';
import { syncSourceOrder } from './source-sync';

type Tx = Prisma.TransactionClient;

/**
 * A PENDING request untouched this long lost its process: twice the carrier phase limit, so a live
 * process has always settled (or aborted) its carrier call before the row can be reclaimed (D6).
 */
export const STALE_PENDING_MS = CARRIER_CALL_LIMIT_MS * 2;
/** Same bound as the migration CHECK on `attempt`. */
export const MAX_ATTEMPTS = 1000;
/** Raw status of the event written when the carrier confirmed the cancel (D7). */
export const CANCEL_EVENT = 'SHIPDE_CANCEL_CONFIRMED';

export function notFound(): never {
  throw new CanonicalApiException(404, 'RESOURCE_NOT_FOUND', 'Không tìm thấy vận đơn');
}

export function conflict(code: string, message: string, next_action: string, retryable = false) {
  return new CanonicalApiException(409, code, message, retryable, next_action);
}

export type LockedShipment = {
  id: string;
  merchant_id: string;
  order_id: string;
  branch_id: string | null;
  warehouse_id: string | null;
  carrier_code: CarrierCodeEnum;
  carrier_account_id: string;
  tracking_code: string;
  current_status: ShipmentStatusEnum;
};

/**
 * D4: serialises every cancel step of one shipment on its row (merchant-scoped, so it also re-checks
 * by id that the shipment still belongs to the session merchant), after the actor lock in planning
 * (`lockForCancel`); the planning transaction takes it before the idempotency, open-request
 * check, the event read and the claim insert, and `recordOutcome` before it writes. Under READ
 * COMMITTED a request with another key waits here for the first one to commit and then reads its
 * committed state (an open request or a CANCELLED shipment). An event insert takes FOR KEY SHARE on
 * this row, so one in flight when the lock is requested has committed before the lock is granted.
 */
export async function lockShipment(tx: Tx, merchant_id: string, id: string) {
  const rows = await tx.$queryRaw<LockedShipment[]>`
    SELECT id::text AS id, merchant_id::text AS merchant_id, order_id::text AS order_id,
      branch_id, warehouse_id,
      carrier_code::text AS carrier_code, carrier_account_id::text AS carrier_account_id,
      tracking_code, current_status::text AS current_status
    FROM shipments
    WHERE id = ${id}::uuid AND merchant_id = ${merchant_id}::uuid FOR UPDATE`;
  return rows[0] ?? notFound();
}

/**
 * D7: a shipment is cancellable only while both its stored status and the status tracking shows
 * (the latest event in EVENT_ORDER, derived by tracking's own `currentState`) are DRAFT/PICKING. The
 * poller can append a pickup or transit event without moving `current_status`, and the merchant
 * sees the event status. Read in the planning transaction after the shipment lock is held: at READ
 * COMMITTED the read takes a new snapshot, so it sees every event committed before the lock was
 * granted (no second connection). The event table has no tenant column; the join scopes it.
 */
export async function assertCancellable(
  tx: Tx,
  merchant_id: string,
  shipment_id: string,
  recorded: ShipmentStatusEnum
) {
  const latest = await tx.shipmentEvent.findFirst({
    where: { shipment_id, shipment: { merchant_id } },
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
  const tracked = currentState(recorded, latest ?? undefined).status;
  if (recorded === 'CANCELLED' || tracked === 'CANCELLED')
    throw conflict('SHIPMENT_ALREADY_CANCELLED', 'Vận đơn đã được hủy', 'RELOAD_SHIPMENT');
  if (!CANCELLABLE.includes(recorded) || !CANCELLABLE.includes(tracked))
    throw conflict(
      'SHIPMENT_NOT_CANCELLABLE',
      'Vận đơn đã được lấy hàng, không thể hủy',
      'CONTACT_CARRIER'
    );
}

/** The status an outcome records; a carrier SUCCEEDED is the only path to CANCELLED. */
export function outcomeStatus(outcome: CancelOutcome): {
  status: CancelStatus;
  failure_code: FailureCode | null;
} {
  if (outcome.kind === 'SUCCEEDED') return { status: 'CANCELLED', failure_code: null };
  if (outcome.kind === 'LOOKUP_UNSUPPORTED')
    return { status: 'MANUAL_REQUIRED', failure_code: 'CARRIER_UNSUPPORTED' };
  if (outcome.kind === 'REJECTED')
    return { status: 'REJECTED', failure_code: outcome.failure_code };
  if (outcome.kind === 'NOT_SENT')
    return { status: 'MANUAL_REQUIRED', failure_code: outcome.failure_code };
  return { status: 'OUTCOME_UNKNOWN', failure_code: null };
}

/**
 * Records the carrier outcome of attempt `attempt` (D6). Any other outcome moves only the request
 * still PENDING at that attempt, so a later reconciliation that claimed the row is never overwritten.
 * A carrier confirmation is a fact about the waybill whatever attempt sent it (a late answer after
 * the call limit included): it settles the request while it is still open (PENDING or
 * OUTCOME_UNKNOWN, at any attempt) and always moves the shipment to CANCELLED with the cancel event
 * on its timeline (D7); that move also syncs the source order (D15). A late confirmation also
 * settles a request already handed to the operator after an unsupported reconciliation read.
 */
export async function recordOutcome(
  tx: Tx,
  actor: ActorContext,
  request: ShipmentCancelRequest,
  outcome: CancelOutcome,
  cid: string
) {
  const { status, failure_code } = outcomeStatus(outcome);
  const confirmed = status === 'CANCELLED';
  const now = new Date();
  const shipment = await lockShipment(tx, request.merchant_id, request.shipment_id);
  const claimed = await tx.shipmentCancelRequest.updateMany({
    where: confirmed
      ? { id: request.id, status: { in: [...OPEN_STATUSES, 'MANUAL_REQUIRED'] } }
      : { id: request.id, status: 'PENDING', attempt: request.attempt },
    data: { status, failure_code, updated_at: now },
  });
  let applied = claimed.count === 1;
  let source_order_synced = false;
  if (confirmed) {
    const moved = await tx.shipment.updateMany({
      where: {
        id: request.shipment_id,
        merchant_id: request.merchant_id,
        NOT: { current_status: 'CANCELLED' },
      },
      data: {
        current_status: 'CANCELLED',
        version: { increment: 1 },
        last_modified_by: actor.userId,
      },
    });
    if (moved.count === 1) {
      applied = true;
      await tx.shipmentEvent.create({
        data: {
          shipment_id: request.shipment_id,
          raw_status: CANCEL_EVENT,
          normalized_status: 'CANCELLED',
          occurred_at: now,
          source: 'CANCEL_COMMAND',
        },
      });
      const sync = {
        merchant_id: request.merchant_id,
        order_id: shipment.order_id,
        shipment_id: request.shipment_id,
        cancel_request_id: request.id,
      };
      source_order_synced = await syncSourceOrder(tx, sync, now, cid);
    }
    // FEAT-LBL-03 D2: the cancelled waybill's label is void in the same transaction (idempotent).
    await voidLabel(tx, {
      merchant_id: request.merchant_id,
      shipment_id: request.shipment_id,
      reason: 'SHIPMENT_CANCELLED',
      user_id: actor.userId,
      correlation_id: cid,
    });
  }
  const facts = confirmed ? { failure_code, source_order_synced } : { failure_code };
  if (applied) await audit(tx, actor, `SHIPMENT_CANCEL_${status}`, request, cid, facts);
}

/**
 * D8: audit holds ids, reason code, state and attempt; the correlation id only when it is a UUID
 * (a client-supplied id could carry a phone number). No tracking code or recipient data.
 */
export function audit(
  tx: Tx,
  actor: ActorContext,
  action: string,
  request: Pick<
    ShipmentCancelRequest,
    'id' | 'merchant_id' | 'shipment_id' | 'reason_code' | 'attempt'
  >,
  cid: string,
  facts: object = {}
) {
  return tx.auditLog.create({
    data: {
      merchant_id: request.merchant_id,
      user_id: actor.userId,
      actor: actor.userId,
      action,
      entity_type: 'Shipment',
      entity_id: request.shipment_id,
      new_value: redactSensitiveData({
        correlation_id: isUuid(cid) ? cid.toLowerCase() : null,
        cancel_request_id: request.id,
        reason_code: request.reason_code,
        attempt: request.attempt,
        ...facts,
      }) as Prisma.InputJsonObject,
    },
  });
}

/** The response body of a request (D9), with the shipment's stored status. */
export async function requestView(tx: Tx, merchant_id: string, id: string) {
  const row = await tx.shipmentCancelRequest.findFirstOrThrow({
    where: { id, merchant_id },
    include: { shipment: { select: { current_status: true } } },
  });
  const status = row.status as CancelStatus;
  return {
    cancel_request_id: row.id,
    shipment_id: row.shipment_id,
    status,
    failure_code: row.failure_code,
    reason_code: row.reason_code,
    attempt: row.attempt,
    shipment_status: row.shipment.current_status,
    next_action: NEXT_ACTION[status],
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

/** Plain frozen data for the adapter; it never sees a Prisma row. */
export async function carrierTarget(
  tx: Tx,
  shipment: LockedShipment,
  environment: string,
  request: Pick<ShipmentCancelRequest, 'id' | 'reason_code'>
): Promise<CarrierCancelRequest> {
  const command =
    shipment.carrier_code === 'JT'
      ? await tx.shipmentCreateCommand.findFirst({
          where: {
            merchant_id: shipment.merchant_id,
            carrier_account_id: shipment.carrier_account_id,
            shipment_id: shipment.id,
            waybill_code: shipment.tracking_code,
            status: 'CREATED',
          },
          select: { id: true },
        })
      : null;
  return Object.freeze({
    ...(command && {
      create_reference: clientReference(command.id),
      reason_code: request.reason_code,
    }),
    merchant_id: shipment.merchant_id,
    carrier_account_id: shipment.carrier_account_id,
    carrier_code: shipment.carrier_code,
    environment,
    tracking_code: shipment.tracking_code,
    client_reference: request.id,
  });
}
