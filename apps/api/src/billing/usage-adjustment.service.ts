import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { BillingAdjustment } from '@shipde/contracts';
import { sessionInvalid } from '../admin-jobs/admin-jobs.service';
import { auditCorrelationId } from '../audit/audit-correlation';
import { CanonicalApiException } from '../auth/auth.service';
import { isUuid } from '../orders/order-input';
import { PrismaService } from '../prisma/prisma.service';
import { runAsMoneyOperator } from '../prisma/tenant-context';
import { isUserActiveStatus } from '../rbac/rbac.service';
import { inactivityThreshold } from '../session/session.service';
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
/** The platform operator as AdminAuthGuard left it on the request; re-read inside the write. */
export type AdjustmentOperator = { userId: string; sessionId: string; sessionTokenHash: string };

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

/**
 * FEAT-BIL-02 A2, review-0912 P1-4: an active, shopless PLATFORM_ADMIN waives or reinstates one
 * billed waybill of a shop, with a reason code and a note; a shop can no longer adjust its own bill.
 */
@Injectable()
export class UsageAdjustmentService {
  constructor(@Inject(PrismaService) private readonly db: PrismaService) {}

  /**
   * D9: the operator's session and user are locked and re-read in the READ COMMITTED transaction
   * that writes; only then does `input` validate the request (a body already read, or its deferred
   * 400/413), so an unauthorized caller never learns whether the body was valid.
   */
  async adjust(
    operator: AdjustmentOperator,
    merchantId: string,
    input: () => AdjustmentInput,
    correlationId: string
  ): Promise<AdjustResult> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await runAsMoneyOperator(() =>
          this.db.$transaction(async (tx) => {
            await this.authorize(tx, operator);
            const request = input();
            if (!isUuid(merchantId))
              fail(404, 'RESOURCE_NOT_FOUND', 'Không tìm thấy phí sử dụng cần điều chỉnh');
            return this.run(tx, operator, merchantId.toLowerCase(), request, correlationId);
          })
        );
      } catch (err) {
        if (!isUniqueViolation(err)) throw err;
        if (attempt >= UNIQUE_ATTEMPTS)
          fail(409, 'CONFLICT', 'Yêu cầu điều chỉnh đang được xử lý, vui lòng thử lại', true);
      }
    }
  }

  /** P1-4: the session row and its user are held FOR SHARE so a revoke or demotion waits for us. */
  private async authorize(tx: Tx, operator: AdjustmentOperator) {
    await tx.$queryRaw`SELECT s.id FROM device_sessions s JOIN users u ON u.id = s.user_id
       WHERE s.id = ${operator.sessionId}::uuid AND u.id = ${operator.userId}::uuid
         FOR SHARE OF s, u`;
    const now = new Date();
    const session = await tx.deviceSession.findFirst({
      where: {
        id: operator.sessionId,
        user_id: operator.userId,
        session_token_hash: operator.sessionTokenHash,
        is_revoked: false,
        revoked_at: null,
        status: 'ACTIVE',
        expires_at: { gt: now },
        last_active_at: { gt: inactivityThreshold(now) },
      },
      select: {
        merchant_id: true,
        auth_assurance: true,
        mfa_verified_at: true,
        user: { select: { merchant_id: true, role: true, status: true } },
      },
    });
    if (!session) throw sessionInvalid();
    if (
      session.merchant_id !== null ||
      session.user.merchant_id !== null ||
      session.user.role !== 'PLATFORM_ADMIN' ||
      !isUserActiveStatus(session.user.status)
    )
      fail(403, 'FORBIDDEN', 'Chỉ quản trị viên nền tảng được điều chỉnh phí sử dụng');
    // Review 6c4a P1: as AdminAuthGuard and the ADM-05 shop lifecycle do, a password-only admin
    // session never waives or reinstates; the live row is re-read here, under the same lock.
    if (session.auth_assurance !== 'MFA' || !session.mfa_verified_at)
      throw new CanonicalApiException(
        403,
        'MFA_REQUIRED',
        'Cần xác thực hai yếu tố để điều chỉnh phí sử dụng',
        false,
        'Đăng nhập lại và xác thực hai yếu tố'
      );
  }

  private async run(
    tx: Tx,
    operator: AdjustmentOperator,
    merchant_id: string,
    input: AdjustmentInput,
    correlationId: string
  ): Promise<AdjustResult> {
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
        created_by: operator.userId,
        created_at: now,
        idempotency_key: input.key,
        request_hash,
      },
    });
    // D13: ids and closed codes, plus the operator's note as the reason; the key and request hash
    // never enter the audit row. It sits in the shop's log so the shop sees who changed its bill.
    await tx.auditLog.create({
      data: {
        merchant_id,
        user_id: operator.userId,
        actor: operator.userId,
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
          actor_role: 'PLATFORM_ADMIN',
          correlation_id: auditCorrelationId(correlationId),
        },
        reason: input.note,
      },
    });
    return { data: view(row, charge), created: true };
  }
}
