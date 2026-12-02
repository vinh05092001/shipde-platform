import { Inject, Injectable } from '@nestjs/common';
import { Prisma, type CarrierCodeEnum, type ClaimPolicyVersion } from '@prisma/client';
import { redactSensitiveData } from '@shipde/config';
import type { ClaimPolicy, ClaimPolicyStatus } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { PrismaService } from '../prisma/prisma.service';
import { isDeadlockOrSerializationError, RbacService } from '../rbac/rbac.service';
import { auditCorrelationId, isUuid } from './claim-policy-input';
import { effectiveRangesOverlap } from './claim-policy-review-input';
import { AUTHOR_PERMISSION, toPolicy, type PolicyActor } from './claim-policies.service';

/** D13: approving or rejecting a pending policy version requires the approve grant. */
export const APPROVE_PERMISSION = 'reconciliation:approve_rate_policy';

const TX_ATTEMPTS = 3;

type LockedPolicyRow = {
  id: string;
  status: string;
  carrier_code: CarrierCodeEnum;
  claim_category: string;
  effective_from: Date;
  effective_to: Date | null;
  created_by: string;
  submitted_by: string | null;
};

type SiblingRangeRow = {
  id: string;
  status: string;
  effective_from: Date;
  effective_to: Date | null;
};

type AuditAction = 'CLAIM_POLICY_SUBMITTED' | 'CLAIM_POLICY_APPROVED' | 'CLAIM_POLICY_REJECTED';

function fail(status: number, code: string, message: string, retryable = false): never {
  throw new CanonicalApiException(status, code, message, retryable);
}

const notFound = (): never => fail(404, 'NOT_FOUND', 'Không tìm thấy chính sách khiếu nại');
const invalidState = (): never =>
  fail(409, 'INVALID_STATE_TRANSITION', 'Trạng thái chính sách khiếu nại không cho phép thao tác');
const selfReviewForbidden = (): never =>
  fail(
    403,
    'SELF_REVIEW_FORBIDDEN',
    'Người tạo hoặc người gửi duyệt không thể tự duyệt chính sách'
  );
const rangeOverlap = (): never =>
  fail(409, 'EFFECTIVE_RANGE_OVERLAP', 'Khoảng thời gian hiệu lực trùng với phiên bản đã duyệt');
const conflict = (): never =>
  fail(409, 'CONFLICT', 'Xung đột giao dịch đồng thời, vui lòng thử lại', true);

/** FEAT-CLP-01 A2: submit, approve and reject transitions for claim policy versions. */
@Injectable()
export class ClaimPolicyReviewService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  /**
   * D14: READ COMMITTED, not RepeatableRead. Every transition takes the shop-row lock as its first
   * statement, so transitions of one shop run one at a time, and each later statement reads a fresh
   * snapshot taken after that lock was granted. A RepeatableRead snapshot is fixed by the lock
   * statement itself, before the wait ends, so it would hide a version created, submitted and
   * approved meanwhile (a new row is neither visible nor locked, so no serialization failure).
   * The retry still covers deadlocks.
   */
  private async runInReviewTx<T>(fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await this.db.$transaction(fn, {
          isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
        });
      } catch (err) {
        const serialConflict =
          !(err instanceof CanonicalApiException) && isDeadlockOrSerializationError(err);
        if (!serialConflict) throw err;
        if (attempt >= TX_ATTEMPTS) conflict();
      }
    }
  }

  private async lockTarget(
    tx: Prisma.TransactionClient,
    merchantId: string,
    id: string
  ): Promise<LockedPolicyRow> {
    if (!isUuid(id)) notFound();
    const policyId = id.toLowerCase();
    const rows = await tx.$queryRaw<LockedPolicyRow[]>`
      SELECT id, status, carrier_code, claim_category, effective_from, effective_to, created_by, submitted_by
      FROM claim_policy_versions
      WHERE id = ${policyId}::uuid AND merchant_id = ${merchantId}::uuid
      FOR UPDATE
    `;
    return rows[0] ?? notFound();
  }

  private assertNotSelfReview(userId: string, row: LockedPolicyRow): void {
    if (userId === row.created_by || userId === row.submitted_by) selfReviewForbidden();
  }

  private async assertNoApprovedOverlap(
    tx: Prisma.TransactionClient,
    merchantId: string,
    row: LockedPolicyRow
  ): Promise<void> {
    // D14: runs after the shop-row lock under READ COMMITTED, so it sees every approval committed
    // before this transition got the lock (no btree_gist extension installed). FOR UPDATE also waits
    // for any in-flight writer of these rows and then reads their latest committed version.
    const siblings = await tx.$queryRaw<SiblingRangeRow[]>`
      SELECT id, status, effective_from, effective_to
      FROM claim_policy_versions
      WHERE merchant_id = ${merchantId}::uuid
        AND carrier_code = ${row.carrier_code}::"CarrierCodeEnum"
        AND claim_category = ${row.claim_category}
      ORDER BY id ASC
      FOR UPDATE
    `;
    for (const sibling of siblings) {
      if (
        sibling.id !== row.id &&
        sibling.status === 'APPROVED' &&
        effectiveRangesOverlap(row, sibling)
      ) {
        rangeOverlap();
      }
    }
  }

  private async transition(params: {
    actor: PolicyActor;
    id: string;
    permission: string;
    expectedStatus: ClaimPolicyStatus;
    toStatus: ClaimPolicyStatus;
    action: AuditAction;
    correlationId: string;
    reasonPresent?: boolean;
    beforeUpdate?: (tx: Prisma.TransactionClient, row: LockedPolicyRow) => Promise<void>;
    data: (now: Date) => Prisma.ClaimPolicyVersionUpdateManyMutationInput;
  }): Promise<ClaimPolicy> {
    const { merchantId, userId } = params.actor;
    const correlation = auditCorrelationId(params.correlationId);
    return this.runInReviewTx(async (tx) => {
      // First statement: serializes all review transitions of this shop (D14).
      await tx.$queryRaw`SELECT id FROM merchants WHERE id = ${merchantId}::uuid FOR NO KEY UPDATE`;
      await this.rbac.lockAndAuthorizeActor(tx, params.actor, [params.permission]);
      const row = await this.lockTarget(tx, merchantId, params.id);
      if (row.status !== params.expectedStatus) invalidState();
      if (params.beforeUpdate) await params.beforeUpdate(tx, row);
      const updated = await tx.claimPolicyVersion.updateMany({
        where: { id: row.id, merchant_id: merchantId, status: params.expectedStatus },
        data: params.data(new Date()),
      });
      if (updated.count !== 1) invalidState();
      const next: ClaimPolicyVersion = await tx.claimPolicyVersion.findFirstOrThrow({
        where: { id: row.id, merchant_id: merchantId },
      });
      // D15: structured metadata only; raw reason and source_reference never enter audit logs.
      const metadata: Record<string, unknown> = {
        policy_id: next.id,
        carrier_code: next.carrier_code,
        claim_category: next.claim_category,
        version: next.version,
        from_status: params.expectedStatus,
        to_status: params.toStatus,
        correlation_id: correlation,
        ...(params.reasonPresent ? { reason_present: true } : {}),
      };
      await tx.auditLog.create({
        data: {
          merchant_id: merchantId,
          user_id: userId,
          actor: userId,
          action: params.action,
          entity_type: 'claim_policy',
          entity_id: next.id,
          old_value: redactSensitiveData({
            status: params.expectedStatus,
          }) as Prisma.InputJsonObject,
          new_value: redactSensitiveData(metadata) as Prisma.InputJsonObject,
          reason: correlation && `correlation_id:${correlation}`,
        },
      });
      return toPolicy(next);
    });
  }

  submit(actor: PolicyActor, id: string, correlationId: string): Promise<ClaimPolicy> {
    return this.transition({
      actor,
      id,
      permission: AUTHOR_PERMISSION,
      expectedStatus: 'DRAFT',
      toStatus: 'PENDING_REVIEW',
      action: 'CLAIM_POLICY_SUBMITTED',
      correlationId,
      data: (now) => ({ status: 'PENDING_REVIEW', submitted_by: actor.userId, submitted_at: now }),
    });
  }

  approve(actor: PolicyActor, id: string, correlationId: string): Promise<ClaimPolicy> {
    return this.transition({
      actor,
      id,
      permission: APPROVE_PERMISSION,
      expectedStatus: 'PENDING_REVIEW',
      toStatus: 'APPROVED',
      action: 'CLAIM_POLICY_APPROVED',
      correlationId,
      beforeUpdate: async (tx, row) => {
        this.assertNotSelfReview(actor.userId, row);
        await this.assertNoApprovedOverlap(tx, actor.merchantId, row);
      },
      data: (now) => ({
        status: 'APPROVED',
        reviewed_by: actor.userId,
        reviewed_at: now,
        review_note: null,
      }),
    });
  }

  reject(
    actor: PolicyActor,
    id: string,
    reason: string,
    correlationId: string
  ): Promise<ClaimPolicy> {
    return this.transition({
      actor,
      id,
      permission: APPROVE_PERMISSION,
      expectedStatus: 'PENDING_REVIEW',
      toStatus: 'REJECTED',
      action: 'CLAIM_POLICY_REJECTED',
      correlationId,
      reasonPresent: true,
      beforeUpdate: async (_tx, row) => this.assertNotSelfReview(actor.userId, row),
      data: (now) => ({
        status: 'REJECTED',
        reviewed_by: actor.userId,
        reviewed_at: now,
        review_note: reason,
      }),
    });
  }
}
