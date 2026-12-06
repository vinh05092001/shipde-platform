import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { redactSensitiveData } from '@shipde/config';
import type { SettlementPolicy } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { sweepMissingStatementsAfterCommit } from '../missing-statements/missing-statement-sweep';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { isDeadlockOrSerializationError, RbacService } from '../rbac/rbac.service';
import { isUuid } from './settlement-policy-input';
import { auditCorrelationId } from './settlement-policy-review-input';
import { authorizePolicyWriter, type PolicyScope } from './settlement-policy-scope';
import { AUTHOR_PERMISSION, toPolicy } from './settlement-policies.service';

/** D10: approving or rejecting needs the approve grant (DEC-013 checker). */
export const APPROVE_PERMISSION = 'reconciliation:approve_rate_policy';

const TX_ATTEMPTS = 3;

type Status = SettlementPolicy['status'];
type LockedRow = { id: string; status: string; created_by: string; submitted_by: string | null };
type Action = 'submitted' | 'approved' | 'rejected';

function fail(status: number, code: string, message: string, retryable = false): never {
  throw new CanonicalApiException(status, code, message, retryable);
}

const notFound = () => fail(404, 'NOT_FOUND', 'Không tìm thấy chính sách đối soát');
const invalidState = () =>
  fail(409, 'INVALID_STATE_TRANSITION', 'Trạng thái chính sách đối soát không cho phép thao tác');
const selfReview = () =>
  fail(403, 'SELF_REVIEW_FORBIDDEN', 'Người tạo hoặc người gửi duyệt không thể tự duyệt');
const rangeOverlap = () =>
  fail(409, 'EFFECTIVE_RANGE_OVERLAP', 'Khoảng hiệu lực trùng với phiên bản đã duyệt');

interface Transition {
  permission: string;
  from: Status;
  to: Status;
  action: Action;
  /** Checker rules run on the locked row, before the update (D10, D11). */
  check?: (tx: Prisma.TransactionClient, row: LockedRow, scope: PolicyScope) => Promise<void>;
  data: (userId: string, now: Date) => Prisma.SettlementPolicyVersionUpdateManyMutationInput;
  reasonPresent?: boolean;
}

/** FEAT-SET-01 A2: submit, approve and reject settlement policy versions (maker-checker). */
@Injectable()
export class SettlementPolicyReviewService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  /**
   * D11: READ COMMITTED, so every statement after the carrier-account lock reads a snapshot taken
   * after the lock was granted and sees each approval committed while this transaction waited. A
   * RepeatableRead snapshot would be fixed before the wait ends and could miss one. Deadlocks and
   * serialization failures are retried, then answered 503 (retryable), as in A1.
   */
  private async inReviewTx<T>(work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await this.db.$transaction(work, {
          isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
        });
      } catch (err) {
        if (err instanceof CanonicalApiException || !isDeadlockOrSerializationError(err)) throw err;
        if (attempt >= TX_ATTEMPTS)
          fail(503, 'SERVICE_UNAVAILABLE', 'Hệ thống đang bận, vui lòng thử lại', true);
      }
    }
  }

  /** The version's account, read inside the caller's tenant and carrier-account grants (D6). */
  private granted(tx: Prisma.TransactionClient, scope: PolicyScope, id: string) {
    return tx.settlementPolicyVersion.findFirst({
      where: { id, merchant_id: scope.merchantId, carrier_account: scope.accounts },
      select: { carrier_account_id: true },
    });
  }

  private async run(actor: ActorContext, id: string, correlationId: string, t: Transition) {
    const correlation = auditCorrelationId(correlationId);
    const { policy, merchantId } = await this.inReviewTx(async (tx) => {
      // D5: actor, role and role permissions locked; scopes from the same locked user row.
      const scope = await authorizePolicyWriter(tx, this.rbac, actor, t.permission);
      const { merchantId, userId } = scope;
      if (!isUuid(id)) notFound();
      const policyId = id.toLowerCase();
      // A foreign, unknown or out-of-grant id is 404 before any lock is taken (D6).
      const target = (await this.granted(tx, scope, policyId)) ?? notFound();
      // D11: one lock per carrier account serialises its review transitions and its creates (D2).
      await tx.$queryRaw`
        SELECT id FROM carrier_accounts
        WHERE id = ${target.carrier_account_id}::uuid AND merchant_id = ${merchantId}::uuid
        FOR NO KEY UPDATE`;
      // Re-read after the lock: the account may have left the grants while this call waited.
      if (!(await this.granted(tx, scope, policyId))) notFound();
      const rows = await tx.$queryRaw<LockedRow[]>`
        SELECT id, status, created_by, submitted_by FROM settlement_policy_versions
        WHERE id = ${policyId}::uuid AND merchant_id = ${merchantId}::uuid
        FOR UPDATE`;
      const row = rows[0] ?? notFound();
      if (row.status !== t.from) invalidState();
      if (t.check) await t.check(tx, row, scope);
      const updated = await tx.settlementPolicyVersion.updateMany({
        where: { id: row.id, merchant_id: merchantId, status: t.from },
        data: t.data(userId, new Date()),
      });
      if (updated.count !== 1) invalidState();
      const next = await tx.settlementPolicyVersion.findFirstOrThrow({
        where: { id: row.id, merchant_id: merchantId },
      });
      // D12: structured fields only; the reject reason and source_reference stay out of the audit.
      const metadata = {
        policy_id: next.id,
        carrier_account_id: next.carrier_account_id,
        version: next.version,
        from_status: t.from,
        to_status: t.to,
        correlation_id: correlation,
        ...(t.reasonPresent && { reason_present: true }),
      };
      await tx.auditLog.create({
        data: {
          merchant_id: merchantId,
          user_id: userId,
          actor: userId,
          action: `settlement_policy.${t.action}`,
          entity_type: 'settlement_policy',
          entity_id: next.id,
          old_value: { status: t.from },
          new_value: redactSensitiveData(metadata) as Prisma.InputJsonObject,
          reason: correlation && `correlation_id:${correlation}`,
        },
      });
      return { policy: toPolicy(next), merchantId };
    });
    if (t.action === 'approved') {
      void sweepMissingStatementsAfterCommit(this.db, {
        merchant_id: merchantId,
        carrier_account_id: policy.carrier_account_id,
      });
    }
    return policy;
  }

  /** D10: the approver differs from the author and from the submitter. */
  private static notSelf(userId: string, row: LockedRow) {
    if (userId === row.created_by || userId === row.submitted_by) selfReview();
  }

  /**
   * D11: no APPROVED version of the same account may share a day with this one (inclusive ranges,
   * a null end is open). Compared in SQL on the stored DATE columns, so no time zone is involved.
   */
  private static async noOverlap(tx: Prisma.TransactionClient, row: LockedRow) {
    const hits = await tx.$queryRaw<{ id: string }[]>`
      SELECT o.id FROM settlement_policy_versions o
      JOIN settlement_policy_versions t ON t.id = ${row.id}::uuid
      WHERE o.merchant_id = t.merchant_id
        AND o.carrier_account_id = t.carrier_account_id
        AND o.status = 'APPROVED'
        AND o.id <> t.id
        AND (t.effective_to IS NULL OR o.effective_from <= t.effective_to)
        AND (o.effective_to IS NULL OR t.effective_from <= o.effective_to)
      LIMIT 1`;
    if (hits.length > 0) rangeOverlap();
  }

  submit(actor: ActorContext, id: string, correlationId: string) {
    return this.run(actor, id, correlationId, {
      permission: AUTHOR_PERMISSION,
      from: 'DRAFT',
      to: 'PENDING_REVIEW',
      action: 'submitted',
      data: (userId, now) => ({
        status: 'PENDING_REVIEW',
        submitted_by: userId,
        submitted_at: now,
      }),
    });
  }

  approve(actor: ActorContext, id: string, correlationId: string) {
    return this.run(actor, id, correlationId, {
      permission: APPROVE_PERMISSION,
      from: 'PENDING_REVIEW',
      to: 'APPROVED',
      action: 'approved',
      check: async (tx, row, scope) => {
        SettlementPolicyReviewService.notSelf(scope.userId, row);
        await SettlementPolicyReviewService.noOverlap(tx, row);
      },
      data: (userId, now) => ({ status: 'APPROVED', reviewed_by: userId, reviewed_at: now }),
    });
  }

  reject(actor: ActorContext, id: string, reason: string, correlationId: string) {
    return this.run(actor, id, correlationId, {
      permission: APPROVE_PERMISSION,
      from: 'PENDING_REVIEW',
      to: 'REJECTED',
      action: 'rejected',
      reasonPresent: true,
      check: async (_tx, row, scope) => SettlementPolicyReviewService.notSelf(scope.userId, row),
      data: (userId, now) => ({
        status: 'REJECTED',
        reviewed_by: userId,
        reviewed_at: now,
        review_note: reason,
      }),
    });
  }
}
