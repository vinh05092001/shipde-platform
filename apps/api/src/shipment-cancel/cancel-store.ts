import type { Prisma, ShipmentCancelRequest } from '@prisma/client';
import { redactSensitiveData } from '@shipde/config';
import { CanonicalApiException } from '../auth/auth.service';
import { voidLabel } from '../labels/label-validity';
import { isUuid } from '../orders/order-input';
import { orderScopes } from '../orders/order-scope';
import type { ActorContext } from '../rbac/rbac.dto';
import type { RbacService } from '../rbac/rbac.service';
import { orderAccess } from '../shipment-drafts/shipment-draft-access';
import { CARRIER_DEADLINE_MS, type CancelOutcome, type FailureCode } from './cancel-gateway';
import { CANCEL_PERMISSION, NEXT_ACTION, type CancelStatus } from './cancel-input';

type Tx = Prisma.TransactionClient;

/** A PENDING request untouched this long lost its process (twice the carrier deadline, D6). */
export const STALE_PENDING_MS = CARRIER_DEADLINE_MS * 2;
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
 * Records the carrier outcome of attempt `attempt` (D6). Only the request still PENDING at that
 * attempt moves, so a later reconciliation that claimed the row is never overwritten. A confirmed
 * cancel moves the shipment to CANCELLED and adds the cancel event to its timeline (D7).
 */
export async function recordOutcome(
  tx: Tx,
  actor: ActorContext,
  request: ShipmentCancelRequest,
  outcome: CancelOutcome,
  cid: string
) {
  const { status, failure_code } = outcomeStatus(outcome);
  const now = new Date();
  const claimed = await tx.shipmentCancelRequest.updateMany({
    where: { id: request.id, status: 'PENDING', attempt: request.attempt },
    data: { status, failure_code, updated_at: now },
  });
  if (claimed.count !== 1) return;
  if (status === 'CANCELLED') {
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
    if (moved.count === 1)
      await tx.shipmentEvent.create({
        data: {
          shipment_id: request.shipment_id,
          raw_status: CANCEL_EVENT,
          normalized_status: 'CANCELLED',
          occurred_at: now,
          source: 'CANCEL_COMMAND',
        },
      });
    // FEAT-LBL-03 D2: the cancelled waybill's label is void in the same transaction.
    await voidLabel(tx, {
      merchant_id: request.merchant_id,
      shipment_id: request.shipment_id,
      reason: 'SHIPMENT_CANCELLED',
      user_id: actor.userId,
      correlation_id: cid,
    });
  }
  await audit(tx, actor, `SHIPMENT_CANCEL_${status}`, request, cid, { failure_code });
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
