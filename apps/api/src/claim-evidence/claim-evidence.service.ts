import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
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
import { claimPolicyFor, withRequirements } from './claim-evidence-policy';
import { readShopActor, recordScopeWhere, recordVisible } from './claim-evidence-scope';
import { checklistView, MAX_SOURCES, type ClaimRow } from './claim-evidence-view';

/** RBAC matrix "Verify/submit claim": gather documents and photos for a claim. No new grant. */
export const EVIDENCE_PERMISSION = 'claim:verify_submit';

/** One more than shown, so the view can tell that a list was cut. */
const TAKE = MAX_SOURCES + 1;

const CLAIM_SELECT = {
  id: true,
  shipment_id: true,
  discrepancy_id: true,
  claim_type: true,
  status: true,
  branch_id: true,
  warehouse_id: true,
  created_at: true,
  shipment: {
    select: {
      id: true,
      merchant_id: true,
      branch_id: true,
      warehouse_id: true,
      carrier_code: true,
    },
  },
} as const;

type RecordScope = Awaited<ReturnType<typeof recordScopeWhere>>;
type Visible = (origin: OrderOrigin) => Promise<boolean>;

const notFound = () =>
  new CanonicalApiException(
    HttpStatus.NOT_FOUND,
    'RESOURCE_NOT_FOUND',
    'Không tìm thấy hồ sơ khiếu nại'
  );

/**
 * FEAT-CLM-02 A1: the evidence already stored for one claim, assembled into the checklist; A2
 * overlays the codes the approved policy in force requires and a completeness verdict.
 */
@Injectable()
export class ClaimEvidenceService {
  constructor(@Inject(PrismaService) private readonly db: PrismaService) {}

  /** One RepeatableRead snapshot: session, grants, scope rows, the claim and its evidence agree. */
  async read(actor: ActorContext, id: string) {
    const outcome = await inScopeSnapshot(this.db, (tx) => this.snapshot(tx, actor, id));
    // Foreign, missing, out-of-scope and malformed ids are refused alike (D2).
    if (!outcome) throw notFound();
    return outcome;
  }

  private async snapshot(tx: Prisma.TransactionClient, sessionActor: ActorContext, id: string) {
    // D1: ordinary reads (no FOR UPDATE on a read); session, user and role pinned to the shop (D7).
    const { merchant_id, actor, permissions } = await readShopActor(tx, sessionActor);
    if (!permissions.has(EVIDENCE_PERMISSION))
      throw new CanonicalApiException(
        403,
        'FORBIDDEN',
        'Bạn không có quyền xem chứng cứ khiếu nại'
      );

    return this.assemble(tx, merchant_id, await orderScopes(tx, actor, permissions), id);
  }

  /**
   * The checklist and its verdict for one claim of `merchant_id`, read in the caller's snapshot with
   * grants the caller has already authorised; null when the claim is malformed, foreign, missing or
   * outside `scopes`. FEAT-CLM-03 A2 (D14) runs it inside the submission transaction.
   */
  async assemble(
    tx: Prisma.TransactionClient,
    merchant_id: string,
    scopes: OrderScopes,
    id: string
  ) {
    const claim =
      isUuid(id) &&
      (await tx.claim.findFirst({
        where: { id: id.toLowerCase(), merchant_id, shipment: { merchant_id } },
        select: CLAIM_SELECT,
      }));
    if (!claim || claim.shipment.merchant_id !== merchant_id) return null;
    const visible: Visible = async (origin) =>
      recordVisible(scopes, await orderOrigin(tx, merchant_id, origin));
    // D2: the merged order read rule on the shipment, and a grant for each dimension the claim names.
    if (!orderInScope(scopes, await orderOrigin(tx, merchant_id, claim.shipment))) return null;
    if (!(await visible(claim))) return null;

    const [{ now }] = await tx.$queryRaw<{ now: Date }[]>`SELECT now() AS now`;
    const scope = await recordScopeWhere(tx, merchant_id, scopes);
    const shipment_id = claim.shipment.id;
    const ret = await tx.returnRecord.findFirst({
      where: { shipment_id, merchant_id },
      select: {
        id: true,
        tracking_code: true,
        return_warehouse_id: true,
        received_at: true,
        created_at: true,
        evidence_urls: true,
      },
    });
    const returnVisible =
      ret !== null && (await visible({ branch_id: null, warehouse_id: ret.return_warehouse_id }));
    const view = checklistView(claim as ClaimRow, {
      returnRecord: returnVisible
        ? {
            id: ret.id,
            photos: ret.evidence_urls.length,
            recorded_at: ret.received_at ?? ret.created_at,
          }
        : null,
      attachments: returnVisible ? await this.attachments(tx, merchant_id, ret, now, scope) : [],
      deliveredEvents: await tx.shipmentEvent.findMany({
        // The event table has no tenant column; the join pins every event to this shop's shipment.
        where: { shipment_id, shipment: { merchant_id }, normalized_status: 'DELIVERED' },
        orderBy: [{ occurred_at: 'desc' }, { id: 'asc' }],
        take: TAKE,
        select: { id: true, occurred_at: true },
      }),
      statementRows: await this.statementRows(tx, merchant_id, claim, scope, visible),
    });
    // D8-D9: the policy is read in the same snapshot as the evidence it is compared with.
    const lookup = await claimPolicyFor(tx, merchant_id, claim);
    return { view: withRequirements(view, lookup), evaluated_at: now.toISOString() };
  }

  /**
   * D3: active, unexpired return evidence uploads (FEAT-COM-06 stores the free-text reference the
   * uploader typed, a return id or a tracking code, as entity_id). The id counts only exactly (the
   * stored lowercase UUID, no case folding) and only when no other return of the shop has it as
   * its tracking code; the tracking code counts only when no other return of the shop shares it
   * or has it as its id. An ambiguous reference counts for neither return, so one upload never
   * matches two returns. Scope is in the query (D5).
   */
  private async attachments(
    tx: Prisma.TransactionClient,
    merchant_id: string,
    ret: { id: string; tracking_code: string },
    now: Date,
    scope: RecordScope
  ) {
    const code = ret.tracking_code;
    const others = (where: Prisma.ReturnRecordWhereInput) =>
      tx.returnRecord.count({ where: { merchant_id, NOT: { id: ret.id }, ...where } });
    // A code clashes with another return's id only when it equals that id exactly: ids are stored
    // as lowercase UUIDs and matched without case folding, so `BBBB…` never names return `bbbb…`
    // (the uuid column itself compares case-insensitively, hence the explicit lowercase test).
    const idShaped = isUuid(code) && code === code.toLowerCase();
    const codeClash = await others({
      OR: [{ tracking_code: code }, ...(idShaped ? [{ id: code }] : [])],
    });
    const idClash = await others({ tracking_code: ret.id });
    const refs = [...(idClash > 0 ? [] : [ret.id]), ...(codeClash > 0 ? [] : [code])];
    if (refs.length === 0) return [];
    return tx.attachment.findMany({
      where: {
        merchant_id,
        entity_type: 'RETURN',
        status: 'ACTIVE',
        deleted_at: null,
        AND: [
          scope,
          { OR: [{ expires_at: null }, { expires_at: { gt: now } }] },
          { entity_id: { in: refs } },
        ],
      },
      orderBy: [{ created_at: 'desc' }, { id: 'asc' }],
      take: TAKE,
      select: { id: true, created_at: true },
    });
  }

  /**
   * D3: statement rows matched to the shipment, plus the row behind the claim's discrepancy when
   * that discrepancy is itself visible (D2). The statement's scope is in the query (D5).
   */
  private async statementRows(
    tx: Prisma.TransactionClient,
    merchant_id: string,
    claim: { shipment_id: string; discrepancy_id: string | null },
    scope: RecordScope,
    visible: Visible
  ) {
    const { shipment_id, discrepancy_id } = claim;
    const discrepancy =
      discrepancy_id &&
      (await tx.discrepancy.findFirst({
        where: { id: discrepancy_id, merchant_id, shipment_id },
        select: { statement_row_id: true, branch_id: true, warehouse_id: true },
      }));
    const rowId = discrepancy && (await visible(discrepancy)) ? discrepancy.statement_row_id : null;
    const rows = await tx.statementRow.findMany({
      where: {
        statement: { merchant_id, ...scope },
        OR: [{ matched_shipment_id: shipment_id }, ...(rowId ? [{ id: rowId }] : [])],
      },
      orderBy: [{ statement: { created_at: 'desc' } }, { id: 'asc' }],
      take: TAKE,
      select: { id: true, statement: { select: { created_at: true } } },
    });
    return rows.map((r) => ({ id: r.id, recorded_at: r.statement.created_at }));
  }
}
