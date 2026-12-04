import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { BillingAdjustment } from '@shipde/contracts';
import { auditCorrelationId } from '../audit/audit-correlation';
import { CanonicalApiException } from '../auth/auth.service';
import { orderScopes } from '../orders/order-scope';
import { PrismaService } from '../prisma/prisma.service';
import { RbacService } from '../rbac/rbac.service';
import { assertLiveSession, BILLING_PERMISSION, type BillingActor } from './billing.service';
import {
  type AdjustmentInput,
  adjustmentRequestHash,
  type AdjustmentKind,
  netAfter,
} from './usage-adjustment-input';
import { ADJUSTMENT_UNITS } from './usage-ledger';

type Tx = Prisma.TransactionClient;
type Charge = { id: string; waybill: string; carrier_account_id: string };
type Stored = {
  id: string;
  billable_event_id: string;
  kind: string;
  reason_code: string;
  created_by: string;
  created_at: Date;
  request_hash: string | null;
};
export type AdjustResult = { data: BillingAdjustment; created: boolean };

/** One rerun after a unique violation on the key: it then replays or conflicts (D12). */
const UNIQUE_ATTEMPTS = 2;

const fail = (status: number, code: string, message: string, retryable = false): never => {
  throw new CanonicalApiException(status, code, message, retryable);
};

function isUniqueViolation(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: unknown }).code === 'P2002';
}

/** D14: the response; `charge_net_units` follows from the kind under the D11 guard. */
function view(row: Stored, charge: Charge): BillingAdjustment {
  const kind = row.kind as AdjustmentKind;
  return {
    id: row.id,
    billable_event_id: row.billable_event_id,
    waybill: charge.waybill,
    carrier_account_id: charge.carrier_account_id,
    kind,
    units: ADJUSTMENT_UNITS[kind],
    reason_code: row.reason_code as BillingAdjustment['reason_code'],
    created_by: row.created_by,
    created_at: row.created_at.toISOString(),
    charge_net_units: kind === 'WAIVER' ? 0 : 1,
  };
}

/** FEAT-BIL-02 A2: a shop-wide finance user waives or reinstates one billed waybill. */
@Injectable()
export class UsageAdjustmentService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  /**
   * D9: the actor is locked and re-authorized in the READ COMMITTED transaction that writes; only
   * then does `input` validate the request (a body already read, or its deferred 400/413), so an
   * unauthorized actor never learns whether the body was valid.
   */
  async adjust(
    actor: BillingActor,
    input: () => AdjustmentInput,
    correlationId: string
  ): Promise<AdjustResult> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.db.$transaction(async (tx) => {
          await this.authorize(tx, actor);
          return this.run(tx, actor, input(), correlationId);
        });
      } catch (err) {
        if (!isUniqueViolation(err)) throw err;
        if (attempt >= UNIQUE_ATTEMPTS)
          fail(409, 'CONFLICT', 'Yêu cầu điều chỉnh đang được xử lý, vui lòng thử lại', true);
      }
    }
  }

  /** D9: Owner, or grants on every branch and warehouse; tenant-wide search never grants a write. */
  private async authorize(tx: Tx, actor: BillingActor) {
    const { actorSnapshot, permSet } = await this.rbac.lockAndAuthorizeActor(tx, actor, []);
    await assertLiveSession(tx, actor);
    if (actorSnapshot.role === 'PLATFORM_ADMIN' || !permSet.has(BILLING_PERMISSION))
      fail(403, 'FORBIDDEN', 'Bạn không có quyền điều chỉnh phí sử dụng');
    const owner = actorSnapshot.role === 'OWNER' && !actorSnapshot.customRoleId;
    const scopes = await orderScopes(tx, actorSnapshot, permSet);
    if (!owner && !(scopes.branches.all && scopes.warehouses.all))
      fail(403, 'FORBIDDEN', 'Điều chỉnh phí sử dụng cần quyền trên toàn cửa hàng');
  }

  private async run(
    tx: Tx,
    actor: BillingActor,
    input: AdjustmentInput,
    correlationId: string
  ): Promise<AdjustResult> {
    const merchant_id = actor.merchantId;
    // D11: the charge is locked first, so adjustments of one charge (and one key on it) serialize.
    const [charge] = await tx.$queryRaw<Charge[]>`
      SELECT id, waybill, carrier_account_id FROM billable_events
       WHERE id = ${input.billable_event_id}::uuid AND merchant_id = ${merchant_id}::uuid
         FOR UPDATE`;
    if (!charge)
      return fail(404, 'RESOURCE_NOT_FOUND', 'Không tìm thấy phí sử dụng cần điều chỉnh');

    const request_hash = adjustmentRequestHash(input);
    const held = await tx.billingAdjustment.findUnique({
      where: { merchant_id_idempotency_key: { merchant_id, idempotency_key: input.key } },
    });
    if (held) {
      // D12: a replay returns the stored adjustment of its own charge, never another shop's row.
      if (held.request_hash !== request_hash || held.billable_event_id !== charge.id)
        fail(409, 'IDEMPOTENCY_CONFLICT', 'Idempotency-Key đã được dùng cho yêu cầu khác');
      return { data: view(held, charge), created: false };
    }

    const count = (kind: string) =>
      tx.billingAdjustment.count({ where: { merchant_id, billable_event_id: charge.id, kind } });
    const waivers = await count('WAIVER');
    const reinstatements = await count('REINSTATEMENT');
    const after = netAfter(input.kind, waivers, reinstatements);
    if (after === null)
      fail(409, 'INVALID_STATE_TRANSITION', 'Phí sử dụng này không thể điều chỉnh như vậy');
    // D11: the time under the lock, not now() (frozen at BEGIN), so the ledger order is the real one.
    const [{ now }] = await tx.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AS now`;
    const row = await tx.billingAdjustment.create({
      data: {
        merchant_id,
        billable_event_id: charge.id,
        kind: input.kind,
        reason_code: input.reason_code,
        created_by: actor.userId,
        created_at: now,
        idempotency_key: input.key,
        request_hash,
      },
    });
    // D13: ids and closed codes only; the key and request hash never enter the audit row.
    await tx.auditLog.create({
      data: {
        merchant_id,
        user_id: actor.userId,
        actor: actor.userId,
        action: 'BILLING_ADJUSTED',
        entity_type: 'BillableEvent',
        entity_id: charge.id,
        old_value: { net_units: 1 - waivers + reinstatements },
        new_value: {
          adjustment_id: row.id,
          kind: input.kind,
          reason_code: input.reason_code,
          units: ADJUSTMENT_UNITS[input.kind],
          net_units: after,
          correlation_id: auditCorrelationId(correlationId),
        },
      },
    });
    return { data: view(row, charge), created: true };
  }
}
