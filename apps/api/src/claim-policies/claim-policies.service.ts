import { Inject, Injectable } from '@nestjs/common';
import { Prisma, type ClaimPolicyVersion } from '@prisma/client';
import { redactSensitiveData } from '@shipde/config';
import type { ClaimPolicy } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import { resolveEffectiveClaimPolicy } from './claim-policy-effective';
import {
  isUuid,
  type EffectiveInput,
  type ListInput,
  type PolicyInput,
} from './claim-policy-input';
import { auditCorrelationId, auditCorrelationReason } from '../audit/audit-correlation';

/** D5: viewing uses the contract-rate grant; authoring a draft uses the rate/policy author grant. */
export const VIEW_PERMISSION = 'reconciliation:view_contract_rates';
export const AUTHOR_PERMISSION = 'reconciliation:author_rate_policy';

/** The session actor with its tenant resolved; platform sessions without a shop never get here. */
export type PolicyActor = ActorContext & { merchantId: string; userId: string };

function notFound(): never {
  throw new CanonicalApiException(404, 'NOT_FOUND', 'Không tìm thấy chính sách khiếu nại');
}

const day = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);
const timestamp = (d: Date | null) => (d ? d.toISOString() : null);

export function toPolicy(row: ClaimPolicyVersion): ClaimPolicy {
  return {
    id: row.id,
    carrier_code: row.carrier_code,
    claim_category: row.claim_category as ClaimPolicy['claim_category'],
    version: row.version,
    status: row.status as ClaimPolicy['status'],
    trigger_event: row.trigger_event as ClaimPolicy['trigger_event'],
    deadline_days: row.deadline_days,
    evidence_requirements: row.evidence_requirements as ClaimPolicy['evidence_requirements'],
    source_reference: row.source_reference,
    effective_from: day(row.effective_from) as string,
    effective_to: day(row.effective_to),
    created_by: row.created_by,
    created_at: row.created_at.toISOString(),
    submitted_by: row.submitted_by,
    submitted_at: timestamp(row.submitted_at),
    reviewed_by: row.reviewed_by,
    reviewed_at: timestamp(row.reviewed_at),
    review_note: row.review_note,
  };
}

/** FEAT-CLP-01 A1: tenant-owned DRAFT claim policy versions. */
@Injectable()
export class ClaimPoliciesService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  /**
   * Appends the next version for (carrier, category) under a tenant lock, with its audit row. The
   * author grant is re-read under row locks after the tenant lock, so a grant revoked while the
   * request waited cannot still create a draft.
   */
  async create(actor: PolicyActor, input: PolicyInput, correlationId: string) {
    const { merchantId, userId } = actor;
    try {
      return await this.db.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM merchants WHERE id = ${merchantId}::uuid FOR NO KEY UPDATE`;
        const { permSet } = await this.rbac.lockAndAuthorizeActor(tx, actor, []);
        if (!permSet.has(AUTHOR_PERMISSION)) {
          throw new CanonicalApiException(403, 'FORBIDDEN', 'Bạn không có quyền tạo chính sách');
        }
        const last = await tx.claimPolicyVersion.findFirst({
          where: {
            merchant_id: merchantId,
            carrier_code: input.carrier_code,
            claim_category: input.claim_category,
          },
          orderBy: { version: 'desc' },
          select: { version: true },
        });
        const row = await tx.claimPolicyVersion.create({
          data: {
            ...input,
            merchant_id: merchantId,
            version: (last?.version ?? 0) + 1,
            status: 'DRAFT',
            created_by: userId,
          },
        });
        // D6: the free-text source reference stays out of the audit trail.
        const metadata = {
          correlation_id: auditCorrelationId(correlationId),
          carrier_code: row.carrier_code,
          claim_category: row.claim_category,
          version: row.version,
          status: row.status,
          trigger_event: row.trigger_event,
          deadline_days: row.deadline_days,
          evidence_requirements: row.evidence_requirements,
        };
        await tx.auditLog.create({
          data: {
            merchant_id: merchantId,
            user_id: userId,
            actor: userId,
            action: 'claim_policy.draft_created',
            entity_type: 'claim_policy',
            entity_id: row.id,
            new_value: redactSensitiveData(metadata) as Prisma.InputJsonObject,
            reason: auditCorrelationReason(correlationId),
          },
        });
        return toPolicy(row);
      });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        throw new CanonicalApiException(
          409,
          'CONFLICT',
          'Phiên bản vừa được tạo, hãy thử lại',
          true
        );
      }
      throw err;
    }
  }

  async list(merchantId: string, q: ListInput) {
    const rows = await this.db.claimPolicyVersion.findMany({
      where: {
        merchant_id: merchantId,
        ...(q.carrier_code && { carrier_code: q.carrier_code }),
        ...(q.claim_category && { claim_category: q.claim_category }),
      },
      orderBy: [
        { carrier_code: 'asc' },
        { claim_category: 'asc' },
        { version: 'desc' },
        { id: 'asc' },
      ],
      skip: (q.page - 1) * q.page_size,
      take: q.page_size,
    });
    return rows.map(toPolicy);
  }

  /** A3 (D23/D24): the approved version in force on the local day, read-only. */
  async effective(merchantId: string, key: EffectiveInput) {
    return toPolicy(await resolveEffectiveClaimPolicy(this.db, merchantId, key));
  }

  /** A foreign, missing or malformed id is the same 404. */
  async get(merchantId: string, id: string) {
    if (!isUuid(id)) notFound();
    const row = await this.db.claimPolicyVersion.findFirst({
      where: { id: id.toLowerCase(), merchant_id: merchantId },
    });
    return row ? toPolicy(row) : notFound();
  }
}
