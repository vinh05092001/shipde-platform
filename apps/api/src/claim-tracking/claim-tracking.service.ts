import { Inject, Injectable } from '@nestjs/common';
import type { ClaimStatusEnum, Prisma } from '@prisma/client';
import type { components } from '@shipde/contracts';
import { auditCorrelationId } from '../audit/audit-correlation';
import { CanonicalApiException } from '../auth/auth.service';
import { isUuid } from '../orders/order-input';
import {
  inScopeSnapshot,
  orderInScope,
  orderOrigin,
  orderScopes,
  type OrderOrigin,
  type OrderScopes,
} from '../orders/order-scope';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import {
  trackingRequestHash,
  type CarrierOutcome,
  type TrackingCommand,
  type TrackingKind,
} from './claim-tracking-input';
import { nextState, vndOut, type StatusAfter } from './claim-tracking-state';

/** RBAC matrix "Verify/submit claim" (OWNER, ACCOUNTANT, FINANCE) covers following a claim up. */
export const TRACKING_PERMISSION = 'claim:verify_submit';
const UNIQUE_ATTEMPTS = 2;

type LockedClaim = {
  id: string;
  status: string;
  carrier_ticket: string | null;
  requested_amount: bigint;
  accepted_amount: bigint;
  branch_id: string | null;
  warehouse_id: string | null;
  shipment_branch_id: string | null;
  shipment_warehouse_id: string | null;
};

type EventRow = {
  id: string;
  claim_id: string;
  kind: string;
  carrier_reference: string | null;
  outcome: string | null;
  accepted_amount: bigint | null;
  status_after: string;
  recorded_by: string;
  recorded_at: Date;
};

/** The contract's `ClaimTrackingEvent`, so the response cannot drift from OpenAPI. */
export interface TrackingResult {
  data: components['schemas']['ClaimTrackingEvent'];
  replayed: boolean;
}

const fail = (status: number, code: string, message: string, retryable = false): never => {
  throw new CanonicalApiException(status, code, message, retryable);
};
const notFound = () => fail(404, 'RESOURCE_NOT_FOUND', 'Không tìm thấy hồ sơ khiếu nại');

function isUniqueViolation(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: unknown }).code === 'P2002';
}

/** D1: a write needs a warehouse or branch grant; tenant-wide search never grants one. */
function writable(scopes: OrderScopes, origin: OrderOrigin): boolean {
  if (scopes.branches.all && scopes.warehouses.all) return true;
  return orderInScope({ ...scopes, tenantWide: false }, origin);
}

function view(row: EventRow, replayed: boolean): TrackingResult {
  return {
    data: {
      event_id: row.id,
      claim_id: row.claim_id,
      kind: row.kind as TrackingKind,
      carrier_reference: row.carrier_reference,
      outcome: row.outcome as CarrierOutcome | null,
      accepted_amount: row.accepted_amount === null ? null : vndOut(row.accepted_amount),
      claim_status: row.status_after as StatusAfter,
      recorded_by: row.recorded_by,
      recorded_at: row.recorded_at.toISOString(),
    },
    replayed,
  };
}

/** FEAT-CLM-04 A1: record the carrier's reference, its response and a supplement on a claim. */
@Injectable()
export class ClaimTrackingService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  /**
   * D4: one RepeatableRead transaction, retried on serialization failure by `inScopeSnapshot`; the
   * claim row is locked FOR UPDATE, so a request that waited behind another step on the same claim
   * reruns against the committed state. A unique violation (a concurrent request took this key)
   * reruns the whole decision once, which then replays or conflicts.
   */
  async record(
    actor: ActorContext,
    id: string,
    input: { key: string; command: TrackingCommand },
    correlationId: string
  ): Promise<TrackingResult> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await inScopeSnapshot(this.db, (tx) =>
          this.run(tx, actor, id, input, correlationId)
        );
      } catch (err) {
        if (!isUniqueViolation(err)) throw err;
        if (attempt >= UNIQUE_ATTEMPTS)
          fail(
            409,
            'CONFLICT',
            'Yêu cầu cập nhật khiếu nại đang được xử lý, vui lòng thử lại',
            true
          );
      }
    }
  }

  private async run(
    tx: Prisma.TransactionClient,
    sessionActor: ActorContext,
    id: string,
    { key, command }: { key: string; command: TrackingCommand },
    correlationId: string
  ): Promise<TrackingResult> {
    // D1: grants re-read under the actor locks; a session ended meanwhile is 401 with LOGIN.
    const { actorSnapshot, permSet } = await this.rbac.lockAndAuthorizeActor(tx, sessionActor, [
      TRACKING_PERMISSION,
    ]);
    const merchant_id = sessionActor.merchantId;
    const claim = isUuid(id) ? await this.lockClaim(tx, merchant_id, id.toLowerCase()) : null;
    if (!claim) return notFound();
    const scopes = await orderScopes(tx, actorSnapshot, permSet);
    const shipment = {
      branch_id: claim.shipment_branch_id,
      warehouse_id: claim.shipment_warehouse_id,
    };
    if (!writable(scopes, await orderOrigin(tx, merchant_id, shipment))) return notFound();
    const named = claim.branch_id !== null || claim.warehouse_id !== null;
    if (named && !writable(scopes, await orderOrigin(tx, merchant_id, claim))) return notFound();

    // D4: the key is the command; the same key and command replays, anything else conflicts.
    const request_hash = trackingRequestHash(claim.id, command);
    const held = await tx.claimTrackingEvent.findUnique({
      where: { merchant_id_idempotency_key: { merchant_id, idempotency_key: key } },
    });
    if (held) {
      if (held.claim_id === claim.id && held.request_hash === request_hash) return view(held, true);
      fail(409, 'IDEMPOTENCY_CONFLICT', 'Idempotency-Key đã được dùng cho yêu cầu khác');
    }
    const step = nextState(claim, command);

    const [{ now }] = await tx.$queryRaw<{ now: Date }[]>`SELECT now() AS now`;
    const reference = command.kind === 'CARRIER_REFERENCE' ? command.carrier_reference : null;
    const row = await tx.claimTrackingEvent.create({
      data: {
        merchant_id,
        claim_id: claim.id,
        kind: command.kind,
        carrier_reference: reference,
        outcome: command.kind === 'CARRIER_RESPONSE' ? command.outcome : null,
        accepted_amount: step.accepted_amount,
        status_after: step.status_after,
        idempotency_key: key,
        request_hash,
        recorded_by: sessionActor.userId,
        recorded_at: now,
      },
    });
    const moved = await tx.claim.updateMany({
      where: { id: claim.id, merchant_id, status: claim.status as ClaimStatusEnum },
      data: {
        status: step.status_after,
        ...(reference !== null && { carrier_ticket: reference }),
        ...(step.accepted_amount !== null && { accepted_amount: step.accepted_amount }),
      },
    });
    if (moved.count !== 1)
      fail(409, 'INVALID_STATE_TRANSITION', 'Trạng thái hồ sơ khiếu nại đã thay đổi');
    const result = view(row, false);
    // D8: ids and closed codes only; the key, the carrier reference and amounts stay out.
    await tx.auditLog.create({
      data: {
        merchant_id,
        user_id: sessionActor.userId,
        actor: sessionActor.userId,
        action: 'CLAIM_TRACKING_RECORDED',
        entity_type: 'claim',
        entity_id: claim.id,
        old_value: { status: claim.status },
        new_value: {
          status: step.status_after,
          event_id: row.id,
          kind: command.kind,
          outcome: command.kind === 'CARRIER_RESPONSE' ? command.outcome : null,
          correlation_id: auditCorrelationId(correlationId),
        },
      },
    });
    return result;
  }

  /** The claim and its shipment, both pinned to the shop; the claim row is locked for the write. */
  private async lockClaim(tx: Prisma.TransactionClient, merchant_id: string, id: string) {
    const rows = await tx.$queryRaw<LockedClaim[]>`
      SELECT c.id, c.status::text AS status, c.carrier_ticket, c.requested_amount,
             c.accepted_amount, c.branch_id, c.warehouse_id,
             s.branch_id AS shipment_branch_id, s.warehouse_id AS shipment_warehouse_id
      FROM claims c
      JOIN shipments s ON s.id = c.shipment_id AND s.merchant_id = ${merchant_id}::uuid
      WHERE c.id = ${id}::uuid AND c.merchant_id = ${merchant_id}::uuid
      FOR UPDATE OF c
    `;
    return rows[0] ?? null;
  }
}
