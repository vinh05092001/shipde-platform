import type { Prisma, ShipmentCancelRequest, ShipmentStatusEnum } from '@prisma/client';
import { redactSensitiveData } from '@shipde/config';
import { CanonicalApiException } from '../auth/auth.service';
import { isUuid } from '../orders/order-input';
import { orderScopes } from '../orders/order-scope';
import type { ActorContext } from '../rbac/rbac.dto';
import type { RbacService } from '../rbac/rbac.service';
import { orderAccess } from '../shipment-drafts/shipment-draft-access';
import { EVENT_ORDER, currentState } from '../tracking/tracking-view';
import {
  CARRIER_CALL_LIMIT_MS,
  type CancelOutcome,
  type CarrierCancelRequest,
  type FailureCode,
} from './cancel-gateway';
import {
  CANCELLABLE,
  CANCEL_PERMISSION,
  NEXT_ACTION,
  OPEN_STATUSES,
  type CancelStatus,
} from './cancel-input';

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

export const SHIPMENT_SELECT = {
  id: true,
  merchant_id: true,
  branch_id: true,
  warehouse_id: true,
  carrier_code: true,
  carrier_account_id: true,
  tracking_code: true,
  current_status: true,
} as const;

export function notFound(): never {
  throw new CanonicalApiException(404, 'RESOURCE_NOT_FOUND', 'Không tìm thấy vận đơn');
}

export function conflict(code: string, message: string, next_action: string, retryable = false) {
  return new CanonicalApiException(409, code, message, retryable, next_action);
}

/**
 * D2: locks the actor and reads its permission and scopes in the caller's repeatable-read snapshot,
 * then the shipment. Foreign, missing, malformed and out-of-read-scope ids are one 404; a shipment the
 * actor may read but not write (the order write rule, or no sender warehouse) is 403 SCOPE_FORBIDDEN.
 */
export async function authorizedShipment(
  rbac: RbacService,
  tx: Tx,
  actor: ActorContext,
  id: string
) {
  const { actorSnapshot, permSet } = await rbac.lockAndAuthorizeActor(tx, actor, []);
  if (actorSnapshot.role === 'PLATFORM_ADMIN' || !permSet.has(CANCEL_PERMISSION))
    throw new CanonicalApiException(
      403,
      'FORBIDDEN_PERMISSION_REQUIRED',
      'Bạn không có quyền hủy vận đơn'
    );
  const scopes = await orderScopes(tx, actorSnapshot, permSet);
  const merchant_id = actor.merchantId;
  const shipment =
    isUuid(id) &&
    (await tx.shipment.findFirst({
      where: { id: id.toLowerCase(), merchant_id },
      select: SHIPMENT_SELECT,
    }));
  if (!shipment) return notFound();
  const access = await orderAccess(tx, merchant_id, scopes, shipment);
  if (access === 'none') return notFound();
  if (access !== 'write')
    throw new CanonicalApiException(
      403,
      'SCOPE_FORBIDDEN',
      'Bạn không được hủy vận đơn của kho hoặc chi nhánh này'
    );
  return shipment;
}

/**
 * D4: serialises every cancel step of one shipment on its row. Taken before the open-request check
 * and the claim insert, and before an outcome is recorded, so a concurrent request with another key
 * waits for the first; under repeatable read a shipment changed since its snapshot (a cancel
 * confirmed meanwhile) fails with 40001 and `inScopeSnapshot` re-reads it in a fresh snapshot.
 */
export async function lockShipment(tx: Tx, merchant_id: string, id: string): Promise<string> {
  const rows = await tx.$queryRaw<{ current_status: string }[]>`
    SELECT current_status::text AS current_status FROM shipments
    WHERE id = ${id}::uuid AND merchant_id = ${merchant_id}::uuid FOR UPDATE`;
  return rows[0]?.current_status ?? notFound();
}

/** Reads events outside the caller's snapshot: the root client, never the transaction. */
export type EventReader = Pick<Prisma.TransactionClient, 'shipmentEvent'>;

/**
 * D7: a shipment is cancellable only while both its stored status and the status tracking shows
 * (the latest event in EVENT_ORDER, derived by tracking's own `currentState`) are DRAFT/PICKING. The
 * poller can append a pickup or transit event without moving `current_status`, and the merchant
 * sees the event status. Called after the shipment row lock is held, with `fresh` the root client:
 * a READ COMMITTED read on its own connection, outside the repeatable-read snapshot taken at
 * authorization. An event insert takes FOR KEY SHARE on the shipment, so an insert in flight when
 * the lock was requested has committed before the lock is granted and a later one waits for the
 * cancel to commit; the fresh read therefore sees every event committed before the cancel holds the
 * lock (the snapshot does not: the insert never touches the shipment row, so no 40001 is raised).
 * The event table has no tenant column; the join scopes it.
 */
export async function assertCancellable(
  fresh: EventReader,
  merchant_id: string,
  shipment_id: string,
  recorded: ShipmentStatusEnum
) {
  const latest = await fresh.shipmentEvent.findFirst({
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
 * on its timeline (D7).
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
  await lockShipment(tx, request.merchant_id, request.shipment_id);
  const claimed = await tx.shipmentCancelRequest.updateMany({
    where: confirmed
      ? { id: request.id, status: { in: OPEN_STATUSES } }
      : { id: request.id, status: 'PENDING', attempt: request.attempt },
    data: { status, failure_code, updated_at: now },
  });
  let applied = claimed.count === 1;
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
    }
  }
  if (applied) await audit(tx, actor, `SHIPMENT_CANCEL_${status}`, request, cid, { failure_code });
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
export function carrierTarget(
  shipment: Awaited<ReturnType<typeof authorizedShipment>>,
  environment: string,
  request: Pick<ShipmentCancelRequest, 'id'>
): CarrierCancelRequest {
  return Object.freeze({
    merchant_id: shipment.merchant_id,
    carrier_account_id: shipment.carrier_account_id,
    carrier_code: shipment.carrier_code,
    environment,
    tracking_code: shipment.tracking_code,
    client_reference: request.id,
  });
}
