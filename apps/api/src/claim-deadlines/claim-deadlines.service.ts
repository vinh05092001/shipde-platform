import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { ClaimDeadline } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { readActorPermissions } from '../carrier-address-mapping/read-actor';
import { inScopeSnapshot } from '../orders/order-scope';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import { CLAIM_TIME_ZONE, computeDeadline, coversDay, dayValue, localDate } from './claim-deadline';
import type { DeadlineQuery } from './claim-deadline-input';

/** RBAC matrix "Verify/submit claim": the deadline is step 2 of a claim (PR-06). No new grant. */
export const DEADLINE_PERMISSION = 'claim:verify_submit';
/** FEAT-CLP-01 A2 status of a reviewed version; drafts and versions under review never count. */
const APPROVED = 'APPROVED';

const POLICY_SELECT = {
  id: true,
  version: true,
  trigger_event: true,
  deadline_days: true,
  evidence_requirements: true,
  effective_from: true,
  effective_to: true,
} as const;

const day = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);

/** FEAT-CLM-01 A1: the claim deadline from the shop's approved, effective claim policy. */
@Injectable()
export class ClaimDeadlinesService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  /** One RepeatableRead snapshot: session, grant and policy rows agree (no locks: a read). */
  calculate(actor: ActorContext, q: DeadlineQuery): Promise<ClaimDeadline> {
    return inScopeSnapshot(this.db, (tx) => this.snapshot(tx, actor, q));
  }

  private async snapshot(tx: Prisma.TransactionClient, actor: ActorContext, q: DeadlineQuery) {
    const permissions = await readActorPermissions(tx, this.rbac, actor);
    if (!permissions.has(DEADLINE_PERMISSION))
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Bạn không có quyền tính hạn khiếu nại');
    // D2: the policy in force on the local day the trigger event happened.
    const trigger = localDate(q.trigger_occurred_at);
    const value = dayValue(trigger);
    const rows = await tx.claimPolicyVersion.findMany({
      where: {
        merchant_id: actor.merchantId as string,
        carrier_code: q.carrier_code,
        claim_category: q.claim_category,
        status: APPROVED,
        effective_from: { lte: value },
        OR: [{ effective_to: null }, { effective_to: { gte: value } }],
      },
      orderBy: { version: 'desc' },
      take: 2,
      select: POLICY_SELECT,
    });
    const effective = rows.filter((row) => coversDay(row, trigger));
    if (effective.length === 0)
      throw new CanonicalApiException(
        422,
        'RULE_NOT_APPROVED',
        'Chưa có chính sách khiếu nại đã duyệt áp dụng cho ngày này'
      );
    // A2 keeps approved ranges apart; if two still overlap the deadline is not guessed.
    if (effective.length > 1)
      throw new CanonicalApiException(
        409,
        'CONFLICT',
        'Có nhiều chính sách đã duyệt cùng áp dụng cho ngày này'
      );
    const policy = effective[0];
    // D1: the deadline counts only from the event the policy names (BR-CLM-01).
    if (policy.trigger_event !== q.trigger_event)
      throw new CanonicalApiException(
        400,
        'VALIDATION_ERROR',
        'Sự kiện bắt đầu tính hạn không khớp chính sách',
        false,
        undefined,
        [
          {
            field: 'trigger_event',
            code: 'TRIGGER_EVENT_MISMATCH',
            message: `Chính sách tính hạn từ sự kiện ${policy.trigger_event}`,
          },
        ]
      );
    return {
      carrier_code: q.carrier_code,
      claim_category: q.claim_category,
      trigger_event: q.trigger_event,
      trigger_occurred_at: q.trigger_occurred_at.toISOString(),
      time_zone: CLAIM_TIME_ZONE,
      deadline_days: policy.deadline_days,
      ...computeDeadline(q.trigger_occurred_at, policy.deadline_days),
      evidence_requirements: policy.evidence_requirements,
      policy: {
        id: policy.id,
        version: policy.version,
        effective_from: day(policy.effective_from) as string,
        effective_to: day(policy.effective_to),
      },
    } as ClaimDeadline;
  }
}
