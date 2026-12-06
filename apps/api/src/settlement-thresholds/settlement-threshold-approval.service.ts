import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { redactSensitiveData } from '@shipde/config';
import { CanonicalApiException } from '../auth/auth.service';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { isDeadlockOrSerializationError, RbacService } from '../rbac/rbac.service';
import type { EffectiveInput } from './settlement-threshold-input';
import {
  authorizeThresholdReader,
  authorizeThresholdWriter,
  type ThresholdScope,
} from './settlement-threshold-scope';
import {
  auditCorrelation,
  isTransactionConflict,
  isUuid,
  toThreshold,
  VIEW_PERMISSION,
} from './settlement-thresholds.service';

/** D10: approving needs the approve grant of the other rate and settlement policies (DEC-013). */
export const APPROVE_PERMISSION = 'reconciliation:approve_rate_policy';

const TX_ATTEMPTS = 3;

type LockedRow = { id: string; status: string; created_by: string };

function fail(status: number, code: string, message: string, retryable = false): never {
  throw new CanonicalApiException(status, code, message, retryable);
}

const notFound = () => fail(404, 'NOT_FOUND', 'Không tìm thấy ngưỡng chuyển tiền');
const invalidState = () =>
  fail(409, 'INVALID_STATE_TRANSITION', 'Trạng thái ngưỡng chuyển tiền không cho phép duyệt');
const dateTaken = () =>
  fail(409, 'EFFECTIVE_DATE_TAKEN', 'Đã có ngưỡng được duyệt với cùng ngày hiệu lực');

/** D10: the author of a version never approves it (DEC-013), whatever grants the author holds. */
export function assertApprovable(row: LockedRow, approverId: string): void {
  if (row.status !== 'DRAFT') invalidState();
  if (row.created_by === approverId) {
    fail(403, 'SELF_REVIEW_FORBIDDEN', 'Người tạo ngưỡng không thể tự duyệt');
  }
}

/** P2034, P2010 with SQLSTATE 40001/40P01 (A1, D5) or a deadlock reported another way. */
const isConflict = (err: unknown) =>
  isTransactionConflict(err) || isDeadlockOrSerializationError(err);

const isUniqueViolation = (err: unknown) =>
  err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002';

/** FEAT-SET-02 A2: approval by a different user and the effective version per account and date. */
@Injectable()
export class SettlementThresholdApprovalService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  /**
   * D12: READ COMMITTED, so every statement after the carrier-account lock sees approvals committed
   * while this transaction waited. Deadlocks and serialization failures are retried, then 503.
   */
  private async inApprovalTx<T>(work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await this.db.$transaction(work, {
          isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
        });
      } catch (err) {
        // D11: the partial unique index is the last word on one approved version per start date.
        if (isUniqueViolation(err)) dateTaken();
        if (err instanceof CanonicalApiException || !isConflict(err)) throw err;
        if (attempt >= TX_ATTEMPTS) fail(503, 'SERVICE_UNAVAILABLE', 'Hệ thống đang bận', true);
      }
    }
  }

  /** The version inside the caller's tenant and carrier-account grants (D13: else 404). */
  private granted(tx: Prisma.TransactionClient, scope: ThresholdScope, id: string) {
    return tx.settlementThresholdVersion.findFirst({
      where: { id, merchant_id: scope.merchantId, carrier_account: scope.accounts },
      select: { carrier_account_id: true, effective_from: true },
    });
  }

  approve(actor: ActorContext, id: string, correlationId: string) {
    const correlation = auditCorrelation(correlationId);
    return this.inApprovalTx(async (tx) => {
      const scope = await authorizeThresholdWriter(tx, this.rbac, actor, APPROVE_PERMISSION);
      const { merchantId, userId } = scope;
      if (!isUuid(id)) notFound();
      const thresholdId = id.toLowerCase();
      // A foreign, unknown or out-of-grant id is 404 before any lock is taken.
      const target = (await this.granted(tx, scope, thresholdId)) ?? notFound();
      // D12: the same account lock as the create (D2) serialises approvals and new versions.
      await tx.$queryRaw`
        SELECT id FROM carrier_accounts
        WHERE id = ${target.carrier_account_id}::uuid AND merchant_id = ${merchantId}::uuid
        FOR NO KEY UPDATE`;
      // The account may have left the caller's grants while this call waited for the lock.
      if (!(await this.granted(tx, scope, thresholdId))) notFound();
      const rows = await tx.$queryRaw<LockedRow[]>`
        SELECT id, status, created_by FROM settlement_threshold_versions
        WHERE id = ${thresholdId}::uuid AND merchant_id = ${merchantId}::uuid
        FOR UPDATE`;
      const row = rows[0] ?? notFound();
      assertApprovable(row, userId);
      const taken = await tx.settlementThresholdVersion.findFirst({
        where: {
          merchant_id: merchantId,
          carrier_account_id: target.carrier_account_id,
          effective_from: target.effective_from,
          status: 'APPROVED',
        },
        select: { id: true },
      });
      if (taken) dateTaken();
      const updated = await tx.settlementThresholdVersion.updateMany({
        where: { id: row.id, merchant_id: merchantId, status: 'DRAFT' },
        data: { status: 'APPROVED', approved_by: userId, approved_at: new Date() },
      });
      if (updated.count !== 1) invalidState();
      const next = await tx.settlementThresholdVersion.findFirstOrThrow({
        where: { id: row.id, merchant_id: merchantId },
      });
      // D14: structured fields only; the source reference stays out of the audit trail.
      const metadata = {
        threshold_id: next.id,
        carrier_account_id: next.carrier_account_id,
        version: next.version,
        from_status: 'DRAFT',
        to_status: 'APPROVED',
        effective_from: next.effective_from.toISOString().slice(0, 10),
        correlation_id: correlation,
      };
      await tx.auditLog.create({
        data: {
          merchant_id: merchantId,
          user_id: userId,
          actor: userId,
          action: 'settlement_threshold.approved',
          entity_type: 'settlement_threshold',
          entity_id: next.id,
          old_value: { status: 'DRAFT' },
          new_value: redactSensitiveData(metadata) as Prisma.InputJsonObject,
          reason: correlation ? `correlation_id:${correlation}` : null,
        },
      });
      return toThreshold(next);
    });
  }

  /**
   * D11: the APPROVED version with the greatest start date on or before `on`, or null. The partial
   * unique index keeps at most one approved version per start date, so the answer is unique. The
   * A3 classifier calls this inside its own transaction with the scope it already holds.
   */
  static async effectiveIn(
    tx: Prisma.TransactionClient,
    scope: Pick<ThresholdScope, 'merchantId' | 'accounts'>,
    q: EffectiveInput
  ) {
    const row = await tx.settlementThresholdVersion.findFirst({
      where: {
        merchant_id: scope.merchantId,
        carrier_account: scope.accounts,
        carrier_account_id: q.carrier_account_id,
        status: 'APPROVED',
        effective_from: { lte: q.on },
      },
      orderBy: { effective_from: 'desc' },
    });
    return row ? toThreshold(row) : null;
  }

  /** D13: an account outside the caller's tenant or grants reads as having no threshold. */
  async effective(actor: ActorContext, q: EffectiveInput) {
    try {
      return await this.db.$transaction(
        async (tx) => {
          const scope = await authorizeThresholdReader(tx, this.rbac, actor, VIEW_PERMISSION);
          return SettlementThresholdApprovalService.effectiveIn(tx, scope, q);
        },
        { isolationLevel: 'RepeatableRead' }
      );
    } catch (err) {
      if (err instanceof CanonicalApiException || !isConflict(err)) throw err;
      fail(503, 'SERVICE_UNAVAILABLE', 'Hệ thống đang bận', true);
    }
  }
}
