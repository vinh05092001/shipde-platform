import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { resolveNotificationDeliveryConfig, type AppConfig } from '@shipde/config';
import type { ClaimTracking } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { readActorPermissions } from '../carrier-address-mapping/read-actor';
import { APP_CONFIG } from '../config.token';
import { isUuid } from '../orders/order-input';
import { inScopeSnapshot } from '../orders/order-scope';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import { agingTier, daysSince, isAcceptedUnpaid } from './claim-tracking-aging';
import { claimReachable, type ClaimPlaces } from './claim-tracking-scope';
import { TRACKING_PERMISSION, view } from './claim-tracking.service';
import { vndOut } from './claim-tracking-state';

/** D9: the timeline is bounded; a claim's steps are entered by people, so 200 is far above use. */
export const TIMELINE_LIMIT = 200;

type ClaimRow = ClaimPlaces & {
  id: string;
  status: string;
  carrier_ticket: string | null;
  requested_amount: bigint;
  accepted_amount: bigint;
  recovered_amount: bigint;
  submitted_at: Date | null;
  now: Date;
};

const notFound = (): never => {
  throw new CanonicalApiException(404, 'RESOURCE_NOT_FOUND', 'Không tìm thấy hồ sơ khiếu nại');
};

/** FEAT-CLM-04 A2: a claim's tracking timeline, its aging and accepted-but-unpaid state. */
@Injectable()
export class ClaimTrackingReadService {
  private readonly escalationHours: readonly number[];

  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService,
    @Inject(APP_CONFIG) config: AppConfig
  ) {
    this.escalationHours = resolveNotificationDeliveryConfig(config).escalationHours;
  }

  /** D9: one RepeatableRead snapshot with ordinary reads; session, grants and rows agree. */
  read(actor: ActorContext, id: string): Promise<ClaimTracking> {
    return inScopeSnapshot(this.db, (tx) => this.snapshot(tx, actor, id));
  }

  private async snapshot(tx: Prisma.TransactionClient, actor: ActorContext, id: string) {
    const permissions = await readActorPermissions(tx, this.rbac, actor);
    if (!permissions.has(TRACKING_PERMISSION))
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Bạn không có quyền theo dõi khiếu nại');
    const merchant_id = actor.merchantId;
    const claim = isUuid(id) ? await this.claim(tx, merchant_id, id.toLowerCase()) : null;
    if (!claim) return notFound();
    if (!(await claimReachable(tx, actor, permissions, merchant_id, claim))) return notFound();

    const where = { merchant_id, claim_id: claim.id };
    const rows = await tx.claimTrackingEvent.findMany({
      where,
      orderBy: [{ recorded_at: 'asc' }, { id: 'asc' }],
      take: TIMELINE_LIMIT + 1,
    });
    const lastResponse = await tx.claimTrackingEvent.findFirst({
      where: { ...where, kind: 'CARRIER_RESPONSE' },
      orderBy: [{ recorded_at: 'desc' }, { id: 'desc' }],
    });
    return this.shape(claim, rows, lastResponse);
  }

  /** The response body (D9–D11); public so the unit rows check it without a database. */
  shape(
    claim: ClaimRow,
    rows: Parameters<typeof view>[0][],
    lastResponse: { recorded_at: Date; status_after: string } | null
  ): ClaimTracking {
    const lastResponseAt = lastResponse?.recorded_at ?? null;
    let accepted_unpaid: ClaimTracking['accepted_unpaid'] = null;
    if (isAcceptedUnpaid(claim)) {
      // While ACCEPTED, the latest response is the acceptance; a claim accepted without a
      // recorded step has no acceptance time, so no days and no tier.
      const at = lastResponse?.status_after === 'ACCEPTED' ? lastResponse.recorded_at : null;
      accepted_unpaid = {
        accepted_at: at?.toISOString() ?? null,
        days: daysSince(at, claim.now),
        aging_tier: at === null ? null : agingTier(at, claim.now, this.escalationHours),
      };
    }
    return {
      claim_id: claim.id,
      claim_status: claim.status as ClaimTracking['claim_status'],
      carrier_reference: claim.carrier_ticket,
      requested_amount: vndOut(claim.requested_amount),
      accepted_amount: vndOut(claim.accepted_amount),
      recovered_amount: vndOut(claim.recovered_amount),
      as_of: claim.now.toISOString(),
      submitted_at: claim.submitted_at?.toISOString() ?? null,
      days_since_submission: daysSince(claim.submitted_at, claim.now),
      last_response_at: lastResponseAt?.toISOString() ?? null,
      days_since_last_response: daysSince(lastResponseAt, claim.now),
      accepted_unpaid,
      events: rows.slice(0, TIMELINE_LIMIT).map((row) => view(row, false).data),
      events_truncated: rows.length > TIMELINE_LIMIT,
    };
  }

  /** The claim, its shipment and its submission, all pinned to the shop; no row lock (a read). */
  private async claim(tx: Prisma.TransactionClient, merchant_id: string, id: string) {
    const rows = await tx.$queryRaw<ClaimRow[]>`
      SELECT c.id, c.status::text AS status, c.carrier_ticket, c.requested_amount,
             c.accepted_amount, c.recovered_amount, c.branch_id, c.warehouse_id,
             s.branch_id AS shipment_branch_id, s.warehouse_id AS shipment_warehouse_id,
             cs.submitted_at, now() AS now
      FROM claims c
      JOIN shipments s ON s.id = c.shipment_id AND s.merchant_id = ${merchant_id}::uuid
      LEFT JOIN claim_submissions cs
        ON cs.claim_id = c.id AND cs.merchant_id = ${merchant_id}::uuid
      WHERE c.id = ${id}::uuid AND c.merchant_id = ${merchant_id}::uuid
    `;
    return rows[0] ?? null;
  }
}
