import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { ClaimDeadlineRecord } from '@shipde/contracts';
import { auditCorrelationId } from '../audit/audit-correlation';
import { CanonicalApiException } from '../auth/auth.service';
import { writable } from '../claim-submissions/claim-submissions.service';
import { isUuid } from '../orders/order-input';
import { inScopeSnapshot, orderOrigin, orderScopes } from '../orders/order-scope';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import { deadlineView } from './claim-deadline';
import { chooseVersion, readTriggers } from './claim-deadline-triggers';
import { DEADLINE_PERMISSION } from './claim-deadlines.service';

/** FEAT-CLP-01 A2 status of a reviewed version; drafts and versions under review never count. */
const APPROVED = 'APPROVED';

type LockedClaim = {
  id: string;
  status: string;
  claim_type: string;
  shipment_id: string;
  carrier_code: string;
  deadline_at: Date;
  deadline_policy_version_id: string | null;
  deadline_trigger_event: string | null;
  deadline_trigger_at: Date | null;
  branch_id: string | null;
  warehouse_id: string | null;
  shipment_branch_id: string | null;
  shipment_warehouse_id: string | null;
};

export interface RecordResult {
  data: ClaimDeadlineRecord;
  changed: boolean;
}

const fail = (status: number, code: string, message: string): never => {
  throw new CanonicalApiException(status, code, message, false);
};
const notFound = () => fail(404, 'RESOURCE_NOT_FOUND', 'Không tìm thấy hồ sơ khiếu nại');
const notApproved = () =>
  fail(422, 'RULE_NOT_APPROVED', 'Chưa có chính sách khiếu nại đã duyệt áp dụng cho hồ sơ này');

/** FEAT-CLM-01 A2: store a DRAFT claim's deadline from its own records and approved policy. */
@Injectable()
export class ClaimDeadlineRecordService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  /** D9: one RepeatableRead transaction under the actor and claim locks. */
  record(actor: ActorContext, id: string, correlationId: string): Promise<RecordResult> {
    return inScopeSnapshot(this.db, (tx) => this.run(tx, actor, id, correlationId));
  }

  private async run(
    tx: Prisma.TransactionClient,
    sessionActor: ActorContext,
    id: string,
    correlationId: string
  ): Promise<RecordResult> {
    const { actorSnapshot, permSet } = await this.rbac.lockAndAuthorizeActor(tx, sessionActor, [
      DEADLINE_PERMISSION,
    ]);
    const merchant_id = sessionActor.merchantId as string;
    const claim = isUuid(id) ? await this.lockClaim(tx, merchant_id, id.toLowerCase()) : null;
    if (!claim) return notFound();
    // D9: a warehouse or branch grant on the shipment and on any dimension the claim names.
    const scopes = await orderScopes(tx, actorSnapshot, permSet);
    const shipment = {
      branch_id: claim.shipment_branch_id,
      warehouse_id: claim.shipment_warehouse_id,
    };
    if (!writable(scopes, await orderOrigin(tx, merchant_id, shipment))) return notFound();
    const named = claim.branch_id !== null || claim.warehouse_id !== null;
    if (named && !writable(scopes, await orderOrigin(tx, merchant_id, claim))) return notFound();
    if (claim.status !== 'DRAFT')
      return fail(
        409,
        'INVALID_STATE_TRANSITION',
        'Hồ sơ khiếu nại đã gửi, không đổi hạn được nữa'
      );

    // D11: the shop's approved versions for this carrier and category, each from its own event.
    const versions = await tx.claimPolicyVersion.findMany({
      where: {
        merchant_id,
        carrier_code: claim.carrier_code as never,
        claim_category: claim.claim_type,
        status: APPROVED,
      },
      orderBy: { version: 'desc' },
      select: {
        id: true,
        version: true,
        trigger_event: true,
        deadline_days: true,
        evidence_requirements: true,
        effective_from: true,
        effective_to: true,
      },
    });
    if (versions.length === 0) return notApproved();
    const choice = chooseVersion(versions, await readTriggers(tx, merchant_id, claim.shipment_id));
    if (choice.kind === 'NOT_RECORDED')
      return fail(
        409,
        'CLAIM_TRIGGER_NOT_RECORDED',
        'Chưa có dữ liệu về sự kiện bắt đầu tính hạn của hồ sơ này'
      );
    if (choice.kind === 'NOT_COVERED') return notApproved();
    if (choice.kind === 'AMBIGUOUS')
      return fail(409, 'CONFLICT', 'Có nhiều chính sách đã duyệt cùng áp dụng cho hồ sơ này');
    const { policy, trigger } = choice;
    const deadline = deadlineView(
      {
        carrier_code: claim.carrier_code,
        claim_category: claim.claim_type,
        trigger_event: policy.trigger_event,
        trigger_occurred_at: trigger.at,
      },
      policy
    );
    // D13: judged at the real time the locks are held (now() is frozen at BEGIN).
    const [{ now }] = await tx.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AS now`;
    const deadlineAt = new Date(deadline.deadline_at);
    const changed =
      claim.deadline_at.getTime() !== deadlineAt.getTime() ||
      claim.deadline_policy_version_id !== policy.id ||
      claim.deadline_trigger_event !== policy.trigger_event ||
      claim.deadline_trigger_at?.getTime() !== trigger.at.getTime();
    if (changed)
      await this.store(tx, sessionActor, claim, deadlineAt, policy, trigger, correlationId);
    return {
      data: {
        claim_id: claim.id,
        deadline,
        trigger_source: trigger.source,
        expired: deadlineAt.getTime() <= now.getTime(),
        evaluated_at: now.toISOString(),
      },
      changed,
    };
  }

  /** D12: the four columns change together; one audit row with ids, codes and instants only. */
  private async store(
    tx: Prisma.TransactionClient,
    actor: ActorContext,
    claim: LockedClaim,
    deadlineAt: Date,
    policy: { id: string; trigger_event: string },
    trigger: { at: Date },
    correlationId: string
  ) {
    const merchant_id = actor.merchantId as string;
    const moved = await tx.claim.updateMany({
      where: { id: claim.id, merchant_id, status: 'DRAFT' },
      data: {
        deadline_at: deadlineAt,
        deadline_policy_version_id: policy.id,
        deadline_trigger_event: policy.trigger_event,
        deadline_trigger_at: trigger.at,
      },
    });
    if (moved.count !== 1)
      fail(409, 'INVALID_STATE_TRANSITION', 'Hồ sơ khiếu nại đã gửi, không đổi hạn được nữa');
    await tx.auditLog.create({
      data: {
        merchant_id,
        user_id: actor.userId,
        actor: actor.userId,
        action: 'CLAIM_DEADLINE_RECORDED',
        entity_type: 'claim',
        entity_id: claim.id,
        old_value: {
          deadline_at: claim.deadline_at.toISOString(),
          policy_version_id: claim.deadline_policy_version_id,
          trigger_event: claim.deadline_trigger_event,
          trigger_at: claim.deadline_trigger_at?.toISOString() ?? null,
        },
        new_value: {
          deadline_at: deadlineAt.toISOString(),
          policy_version_id: policy.id,
          trigger_event: policy.trigger_event,
          trigger_at: trigger.at.toISOString(),
          correlation_id: auditCorrelationId(correlationId),
        },
      },
    });
  }

  /** The claim with its shipment's carrier and origin, both pinned to the shop; claim row locked. */
  private async lockClaim(tx: Prisma.TransactionClient, merchant_id: string, id: string) {
    const rows = await tx.$queryRaw<LockedClaim[]>`
      SELECT c.id, c.status::text AS status, c.claim_type, c.shipment_id,
             s.carrier_code::text AS carrier_code, c.deadline_at, c.deadline_policy_version_id,
             c.deadline_trigger_event, c.deadline_trigger_at, c.branch_id, c.warehouse_id,
             s.branch_id AS shipment_branch_id, s.warehouse_id AS shipment_warehouse_id
      FROM claims c
      JOIN shipments s ON s.id = c.shipment_id AND s.merchant_id = ${merchant_id}::uuid
      WHERE c.id = ${id}::uuid AND c.merchant_id = ${merchant_id}::uuid
      FOR UPDATE OF c
    `;
    return rows[0] ?? null;
  }
}
