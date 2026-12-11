import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { components } from '@shipde/contracts';
import { auditCorrelationId } from '../audit/audit-correlation';
import { CanonicalApiException } from '../auth/auth.service';
import { ClaimEvidenceService } from '../claim-evidence/claim-evidence.service';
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
import { submissionGate } from './claim-submission-gate';
import {
  submitRequestHash,
  type CarrierSubmissionStatus,
  type SubmissionMode,
} from './claim-submission-input';
import { requireCapability } from '../auth/capability-gate';

/** RBAC matrix "Verify/submit claim" (OWNER, ACCOUNTANT, FINANCE). No new grant. */
export const SUBMIT_PERMISSION = 'claim:verify_submit';

const MODE: SubmissionMode = 'CONFIRMED';
/** D5: no carrier claim adapter is wired, so a person files the claim with the carrier. */
const CARRIER_STATUS: CarrierSubmissionStatus = 'MANUAL_REQUIRED';
const UNIQUE_ATTEMPTS = 2;

type LockedClaim = {
  id: string;
  status: string;
  deadline_at: Date | null;
  has_amount: boolean;
  branch_id: string | null;
  warehouse_id: string | null;
  shipment_branch_id: string | null;
  shipment_warehouse_id: string | null;
};

type SubmissionRow = {
  id: string;
  claim_id: string;
  mode: string;
  carrier_status: string;
  submitted_by: string;
  submitted_at: Date;
};

/** The contract's `ClaimSubmission`, so the response cannot drift from OpenAPI. */
export interface SubmitResult {
  data: components['schemas']['ClaimSubmission'];
  replayed: boolean;
}

const fail = (status: number, code: string, message: string, retryable = false): never => {
  throw new CanonicalApiException(status, code, message, retryable);
};
const notFound = () => fail(404, 'RESOURCE_NOT_FOUND', 'Không tìm thấy hồ sơ khiếu nại');
const invalidState = () =>
  fail(409, 'INVALID_STATE_TRANSITION', 'Trạng thái hồ sơ khiếu nại không cho phép gửi');

function isUniqueViolation(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: unknown }).code === 'P2002';
}

/** D1: a write needs a warehouse or branch grant; tenant-wide search never grants one. */
export function writable(scopes: OrderScopes, origin: OrderOrigin): boolean {
  if (scopes.branches.all && scopes.warehouses.all) return true;
  return orderInScope({ ...scopes, tenantWide: false }, origin);
}

function view(row: SubmissionRow, replayed: boolean): SubmitResult {
  return {
    data: {
      submission_id: row.id,
      claim_id: row.claim_id,
      claim_status: 'SUBMITTED',
      mode: row.mode as SubmissionMode,
      carrier_status: row.carrier_status as CarrierSubmissionStatus,
      submitted_by: row.submitted_by,
      submitted_at: row.submitted_at.toISOString(),
    },
    replayed,
  };
}

/** FEAT-CLM-03 A1: a person confirms a DRAFT claim once; ShipDe records it for manual filing. */
@Injectable()
export class ClaimSubmissionsService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService,
    @Inject(ClaimEvidenceService) private readonly evidence: ClaimEvidenceService
  ) {}

  /**
   * D4: one RepeatableRead transaction, retried on serialization failure by `inScopeSnapshot`. A
   * unique violation means a concurrent request took this key or this claim: the whole decision
   * runs once more and then sees that row (replay, conflict or already submitted).
   */
  async submit(
    actor: ActorContext,
    id: string,
    key: string,
    correlationId: string
  ): Promise<SubmitResult> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await inScopeSnapshot(this.db, (tx) => this.run(tx, actor, id, key, correlationId));
      } catch (err) {
        if (!isUniqueViolation(err)) throw err;
        if (attempt >= UNIQUE_ATTEMPTS)
          fail(409, 'CONFLICT', 'Yêu cầu gửi khiếu nại đang được xử lý, vui lòng thử lại', true);
      }
    }
  }

  private async run(
    tx: Prisma.TransactionClient,
    sessionActor: ActorContext,
    id: string,
    key: string,
    correlationId: string
  ): Promise<SubmitResult> {
    // D1: grants re-read under the actor locks; a session ended meanwhile is 401 with LOGIN.
    const { actorSnapshot, permSet } = await this.rbac.lockAndAuthorizeActor(tx, sessionActor, [
      SUBMIT_PERMISSION,
    ]);
    const merchant_id = sessionActor.merchantId;
    // FEAT-ADM-06 D4: submitting a claim needs CLAIMS; reading existing claims never does.
    await requireCapability(tx, merchant_id, 'CLAIMS', sessionActor);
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

    // D4: the key is the command; the same key for this claim replays, for another it conflicts.
    const request_hash = submitRequestHash(claim.id);
    const held = await tx.claimSubmission.findUnique({
      where: { merchant_id_idempotency_key: { merchant_id, idempotency_key: key } },
    });
    if (held) {
      if (held.claim_id === claim.id && held.request_hash === request_hash) return view(held, true);
      fail(409, 'IDEMPOTENCY_CONFLICT', 'Idempotency-Key đã được dùng cho yêu cầu khác');
    }
    // D3: never a second submission of one claim (no blind resend), whatever the key.
    const sent = await tx.claimSubmission.findUnique({ where: { claim_id: claim.id } });
    if (sent) fail(409, 'CLAIM_ALREADY_SUBMITTED', 'Hồ sơ khiếu nại đã được gửi');
    if (claim.status !== 'DRAFT') invalidState();
    // D3: the deadline is judged at the real time the actor and claim locks are held, not by
    // now(), which is frozen at BEGIN and would let a request that waited for a lock submit late.
    // The same reading is the recorded submitted_at, so a submission is always before its deadline.
    const [{ now }] = await tx.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AS now`;
    if (!claim.deadline_at)
      return fail(409, 'CLAIM_DEADLINE_NOT_RECORDED', 'Chưa xác định hạn khiếu nại, không thể gửi');
    if (claim.deadline_at.getTime() <= now.getTime())
      fail(409, 'CLAIM_DEADLINE_PASSED', 'Đã quá hạn khiếu nại, không thể gửi');
    if (!claim.has_amount) fail(409, 'CLAIM_INCOMPLETE', 'Hồ sơ khiếu nại chưa có số tiền yêu cầu');
    // D14: the merged FEAT-CLM-02 verdict, in this snapshot, over evidence the submitter may see.
    const checklist = await this.evidence.assemble(tx, merchant_id, scopes, claim.id);
    if (!checklist) return notFound();
    const policy = submissionGate(checklist.view.completeness);

    const row = await tx.claimSubmission.create({
      data: {
        merchant_id,
        claim_id: claim.id,
        idempotency_key: key,
        request_hash,
        mode: MODE,
        carrier_status: CARRIER_STATUS,
        submitted_by: sessionActor.userId,
        submitted_at: now,
      },
    });
    const moved = await tx.claim.updateMany({
      where: { id: claim.id, merchant_id, status: 'DRAFT' },
      data: { status: 'SUBMITTED' },
    });
    if (moved.count !== 1) invalidState();
    // D8: ids and closed codes only; the key and any client text never enter the audit row.
    await tx.auditLog.create({
      data: {
        merchant_id,
        user_id: sessionActor.userId,
        actor: sessionActor.userId,
        action: 'CLAIM_SUBMITTED',
        entity_type: 'claim',
        entity_id: claim.id,
        old_value: { status: 'DRAFT' },
        new_value: {
          status: 'SUBMITTED',
          submission_id: row.id,
          mode: MODE,
          carrier_status: CARRIER_STATUS,
          ...policy,
          correlation_id: auditCorrelationId(correlationId),
        },
      },
    });
    return view(row, false);
  }

  /** The claim and its shipment, both pinned to the shop; the claim row is locked for the write. */
  private async lockClaim(tx: Prisma.TransactionClient, merchant_id: string, id: string) {
    const rows = await tx.$queryRaw<LockedClaim[]>`
      SELECT c.id, c.status::text AS status, c.deadline_at,
             c.requested_amount > 0 AS has_amount, c.branch_id, c.warehouse_id,
             s.branch_id AS shipment_branch_id, s.warehouse_id AS shipment_warehouse_id
      FROM claims c
      JOIN shipments s ON s.id = c.shipment_id AND s.merchant_id = ${merchant_id}::uuid
      WHERE c.id = ${id}::uuid AND c.merchant_id = ${merchant_id}::uuid
      FOR UPDATE OF c
    `;
    return rows[0] ?? null;
  }
}
