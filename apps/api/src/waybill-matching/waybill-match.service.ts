import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { WaybillMatch } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { accountScope } from '../carrier-accounts/carrier-account-scope';
import { inScopeSnapshot, orderInScope, orderOrigin, orderScopes } from '../orders/order-scope';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import { readTrackingActor } from '../tracking/tracking-actor';
import { decideSourceOrderMatch, withSecondary } from './source-order-match';
import {
  WAYBILL_NORMALIZATION_VERSION,
  WAYBILL_TRIM_CHARS,
  decideExactMatch,
  type MatchQuery,
} from './waybill-match';

/** RBAC matrix "Run/review audit": Owner, Accountant and Finance. No new permission. */
export const MATCH_PERMISSION = 'reconciliation:run_review_audit';
/** D4 (and FEAT-MAT-02 D3): more candidates than this is AMBIGUOUS, never a match. */
export const CANDIDATE_LIMIT = 20;

type CandidateRow = {
  id: string;
  order_id: string;
  order_code: string;
  carrier_code: string;
  tracking_code: string;
  current_status: string;
  branch_id: string | null;
  warehouse_id: string | null;
};

function notFound(): never {
  throw new CanonicalApiException(
    HttpStatus.NOT_FOUND,
    'RESOURCE_NOT_FOUND',
    'Không tìm thấy tài khoản hãng hoặc vận đơn'
  );
}

/**
 * FEAT-MAT-01 A1: primary exact match of one waybill within one carrier account of the shop.
 * FEAT-MAT-02 A1: when that finds nothing, the secondary exact match by source order id.
 */
@Injectable()
export class WaybillMatchService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  /** D5: one RepeatableRead snapshot holds session, grants, account scope and candidates. */
  match(actor: ActorContext, query: MatchQuery): Promise<WaybillMatch> {
    return inScopeSnapshot(this.db, (tx) => this.snapshot(tx, actor, query));
  }

  private async snapshot(
    tx: Prisma.TransactionClient,
    sessionActor: ActorContext,
    query: MatchQuery
  ): Promise<WaybillMatch> {
    const { actor, permissions } = await readTrackingActor(
      tx,
      this.rbac,
      sessionActor,
      MATCH_PERMISSION
    );
    const merchant_id = actor.merchantId;
    const user = await tx.user.findFirst({
      where: { id: actor.userId, merchant_id },
      select: { store_scopes: true, warehouse_scopes: true, carrier_account_scopes: true },
    });
    if (!user) return notFound();
    // D6: the carrier-account read rule; foreign, missing and out-of-scope accounts look alike.
    const scope = accountScope({ owner: actor.role === 'OWNER' && !actor.customRoleId, ...user });
    const account = await tx.carrierAccount.findFirst({
      where: { AND: [{ id: query.carrierAccountId, merchant_id }, scope] },
      select: { id: true },
    });
    if (!account) return notFound();
    // Case and surrounding whitespace are tolerated in stored codes. The predicate is a superset of
    // v1: btrim strips the same set as String.prototype.trim (a bare btrim strips only spaces and
    // would hide a tab-wrapped twin, turning AMBIGUOUS into MATCHED), and upper() under the C
    // collation changes ASCII letters only. decideExactMatch re-checks each row with the same
    // normalizer, so the database can never widen a match.
    const rows = await tx.$queryRaw<CandidateRow[]>`
      SELECT id::text, order_id::text, order_code, carrier_code::text, tracking_code,
             current_status::text, branch_id, warehouse_id
      FROM shipments
      WHERE merchant_id = ${merchant_id}::uuid
        AND carrier_account_id = ${account.id}::uuid
        AND upper(btrim(tracking_code, ${WAYBILL_TRIM_CHARS}::text) COLLATE "C") = ${query.waybill}
      ORDER BY id
      LIMIT ${CANDIDATE_LIMIT + 1}`;
    const truncated = rows.length > CANDIDATE_LIMIT;
    const primary = decideExactMatch(query.waybill, rows.slice(0, CANDIDATE_LIMIT), truncated);
    // FEAT-MAT-02 D1/D3: only when the primary rule found nothing, the same shop and account's
    // shipments whose order code is exactly the source order id; one candidate or no match.
    const decision = await withSecondary(primary, query.sourceOrderId, async (sourceOrderId) => {
      const byOrder = await tx.$queryRaw<CandidateRow[]>`
        SELECT id::text, order_id::text, order_code, carrier_code::text, tracking_code,
               current_status::text, branch_id, warehouse_id
        FROM shipments
        WHERE merchant_id = ${merchant_id}::uuid
          AND carrier_account_id = ${account.id}::uuid
          AND order_code = ${sourceOrderId}
        ORDER BY id
        LIMIT ${CANDIDATE_LIMIT + 1}`;
      const capped = byOrder.length > CANDIDATE_LIMIT;
      return decideSourceOrderMatch(sourceOrderId, byOrder.slice(0, CANDIDATE_LIMIT), capped);
    });
    const shipment = decision.shipment;
    // D6: a matched shipment outside the caller's branch/warehouse scope is refused like a miss,
    // whichever rule matched it.
    if (shipment) {
      const scopes = await orderScopes(tx, actor, permissions);
      if (!orderInScope(scopes, await orderOrigin(tx, merchant_id, shipment))) return notFound();
    }
    return {
      carrier_account_id: account.id,
      normalized_waybill: query.waybill,
      normalization_version: WAYBILL_NORMALIZATION_VERSION,
      source_order_id: query.sourceOrderId,
      rule: decision.rule,
      status: decision.status,
      reason: decision.reason,
      shipment: shipment && {
        id: shipment.id,
        order_id: shipment.order_id,
        order_code: shipment.order_code,
        carrier_code: shipment.carrier_code as NonNullable<
          WaybillMatch['shipment']
        >['carrier_code'],
        tracking_code: shipment.tracking_code,
        current_status: shipment.current_status as NonNullable<
          WaybillMatch['shipment']
        >['current_status'],
      },
    };
  }
}
