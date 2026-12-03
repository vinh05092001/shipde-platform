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
import {
  WAYBILL_NORMALIZATION_VERSION,
  WAYBILL_TRIM_CHARS,
  decideExactMatch,
  type MatchQuery,
  type MatchStatus,
} from './waybill-match';

/** RBAC matrix "Run/review audit": Owner, Accountant and Finance. No new permission. */
export const MATCH_PERMISSION = 'reconciliation:run_review_audit';
/** D4: more candidates than this is reported as AMBIGUOUS, never as a match. */
export const CANDIDATE_LIMIT = 20;

export type CandidateRow = {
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

/** The exact-rule outcome inside one snapshot; a MATCHED shipment has passed the order scope. */
export type ExactMatchOutcome = {
  merchantId: string;
  accountId: string;
  status: MatchStatus;
  shipment: CandidateRow | null;
};

/**
 * D5, D6: live actor, account read rule, candidate read and the order scope of a matched shipment,
 * all in the caller's RepeatableRead snapshot. Shared with FEAT-MAT-04 (processing status).
 */
export async function exactMatchInSnapshot(
  tx: Prisma.TransactionClient,
  rbac: RbacService,
  sessionActor: ActorContext,
  query: MatchQuery
): Promise<ExactMatchOutcome> {
  const { actor, permissions } = await readTrackingActor(tx, rbac, sessionActor, MATCH_PERMISSION);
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
  const decision = decideExactMatch(query.waybill, rows.slice(0, CANDIDATE_LIMIT), truncated);
  const shipment = decision.shipment;
  // D6: a matched shipment outside the caller's branch/warehouse scope is refused like a miss.
  if (shipment) {
    const scopes = await orderScopes(tx, actor, permissions);
    if (!orderInScope(scopes, await orderOrigin(tx, merchant_id, shipment))) return notFound();
  }
  return { merchantId: merchant_id, accountId: account.id, status: decision.status, shipment };
}

type ShipmentView = NonNullable<WaybillMatch['shipment']>;

/** The contract view of a matched shipment row. */
export function shipmentView(shipment: CandidateRow | null): ShipmentView | null {
  return (
    shipment && {
      id: shipment.id,
      order_id: shipment.order_id,
      order_code: shipment.order_code,
      carrier_code: shipment.carrier_code as ShipmentView['carrier_code'],
      tracking_code: shipment.tracking_code,
      current_status: shipment.current_status as ShipmentView['current_status'],
    }
  );
}

/** FEAT-MAT-01 A1: primary exact match of one waybill within one carrier account of the shop. */
@Injectable()
export class WaybillMatchService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  /** D5: one RepeatableRead snapshot holds session, grants, account scope and candidates. */
  match(actor: ActorContext, query: MatchQuery): Promise<WaybillMatch> {
    return inScopeSnapshot(this.db, async (tx) => {
      const outcome = await exactMatchInSnapshot(tx, this.rbac, actor, query);
      return {
        carrier_account_id: outcome.accountId,
        normalized_waybill: query.waybill,
        normalization_version: WAYBILL_NORMALIZATION_VERSION,
        rule: 'PRIMARY_EXACT',
        status: outcome.status,
        shipment: shipmentView(outcome.shipment),
      };
    });
  }
}
