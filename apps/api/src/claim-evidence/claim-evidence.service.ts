import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import { readActorPermissions } from '../carrier-address-mapping/read-actor';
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
  shipment: { select: { id: true, merchant_id: true, branch_id: true, warehouse_id: true } },
} as const;

const notFound = () =>
  new CanonicalApiException(
    HttpStatus.NOT_FOUND,
    'RESOURCE_NOT_FOUND',
    'Không tìm thấy hồ sơ khiếu nại'
  );

/** FEAT-CLM-02 A1: the evidence already stored for one claim, assembled into the checklist. */
@Injectable()
export class ClaimEvidenceService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  /** One RepeatableRead snapshot: session, grants, scope rows, the claim and its evidence agree. */
  async read(actor: ActorContext, id: string) {
    const outcome = await inScopeSnapshot(this.db, (tx) => this.snapshot(tx, actor, id));
    // Foreign, missing, out-of-scope and malformed ids are refused alike (D2).
    if (!outcome) throw notFound();
    return outcome;
  }

  private async snapshot(tx: Prisma.TransactionClient, sessionActor: ActorContext, id: string) {
    // D1: ordinary reads (no FOR UPDATE on a read); the session and grant are re-checked here.
    const permissions = await readActorPermissions(tx, this.rbac, sessionActor);
    const merchant_id = sessionActor.merchantId;
    const user =
      merchant_id &&
      (await tx.user.findFirst({
        where: { id: sessionActor.userId, merchant_id },
        select: { role: true, custom_role_id: true },
      }));
    if (!merchant_id || !user || user.role === 'PLATFORM_ADMIN')
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    if (!permissions.has(EVIDENCE_PERMISSION))
      throw new CanonicalApiException(
        403,
        'FORBIDDEN',
        'Bạn không có quyền xem chứng cứ khiếu nại'
      );
    const actor = {
      ...sessionActor,
      role: user.role,
      customRoleId: user.custom_role_id ?? undefined,
    };

    const claim =
      isUuid(id) &&
      (await tx.claim.findFirst({
        where: { id: id.toLowerCase(), merchant_id },
        select: CLAIM_SELECT,
      }));
    if (!claim || claim.shipment.merchant_id !== merchant_id) return null;
    const scopes = await orderScopes(tx, actor, permissions);
    const visible = (origin: OrderOrigin) => this.visible(tx, merchant_id, scopes, origin);
    // D2: the merged order read rule on the claim's shipment, and on the claim's own origin.
    if (!orderInScope(scopes, await orderOrigin(tx, merchant_id, claim.shipment))) return null;
    if (!(await visible(claim))) return null;

    const [{ now }] = await tx.$queryRaw<{ now: Date }[]>`SELECT now() AS now`;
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
      attachments: returnVisible ? await this.attachments(tx, merchant_id, ret, now, visible) : [],
      deliveredEvents: await tx.shipmentEvent.findMany({
        // The event table has no tenant column; the join pins every event to this shop's shipment.
        where: { shipment_id, shipment: { merchant_id }, normalized_status: 'DELIVERED' },
        orderBy: [{ occurred_at: 'desc' }, { id: 'asc' }],
        take: TAKE,
        select: { id: true, occurred_at: true },
      }),
      statementRows: await this.statementRows(tx, merchant_id, claim, visible),
    });
    return { view, evaluated_at: now.toISOString() };
  }

  /** Branch and warehouse a record names, when present, must be granted (D2). */
  private async visible(
    tx: Prisma.TransactionClient,
    merchant_id: string,
    scopes: OrderScopes,
    origin: OrderOrigin
  ) {
    if (origin.branch_id === null && origin.warehouse_id === null) return true;
    return orderInScope(scopes, await orderOrigin(tx, merchant_id, origin));
  }

  /**
   * D3: active, unexpired return evidence uploads (FEAT-COM-06 stores the return id or tracking
   * code as entity_id). The tracking code counts only when no other return of the shop shares it.
   */
  private async attachments(
    tx: Prisma.TransactionClient,
    merchant_id: string,
    ret: { id: string; tracking_code: string },
    now: Date,
    visible: (origin: OrderOrigin) => Promise<boolean>
  ) {
    const sharedCode =
      (await tx.returnRecord.count({ where: { merchant_id, tracking_code: ret.tracking_code } })) >
      1;
    const rows = await tx.attachment.findMany({
      where: {
        merchant_id,
        entity_type: 'RETURN',
        status: 'ACTIVE',
        deleted_at: null,
        AND: [
          { OR: [{ expires_at: null }, { expires_at: { gt: now } }] },
          {
            OR: [
              { entity_id: { equals: ret.id, mode: 'insensitive' } },
              ...(sharedCode ? [] : [{ entity_id: ret.tracking_code }]),
            ],
          },
        ],
      },
      orderBy: [{ created_at: 'desc' }, { id: 'asc' }],
      take: TAKE,
      select: { id: true, created_at: true, branch_id: true, warehouse_id: true },
    });
    const shown = [];
    for (const row of rows) if (await visible(row)) shown.push(row);
    return shown;
  }

  /** D3: statement rows matched to the shipment, plus the row behind the claim's discrepancy. */
  private async statementRows(
    tx: Prisma.TransactionClient,
    merchant_id: string,
    claim: { shipment_id: string; discrepancy_id: string | null },
    visible: (origin: OrderOrigin) => Promise<boolean>
  ) {
    const { shipment_id, discrepancy_id } = claim;
    const discrepancy =
      discrepancy_id &&
      (await tx.discrepancy.findFirst({
        where: { id: discrepancy_id, merchant_id, shipment_id },
        select: { statement_row_id: true },
      }));
    const rowId = discrepancy ? discrepancy.statement_row_id : null;
    const rows = await tx.statementRow.findMany({
      where: {
        statement: { merchant_id },
        OR: [{ matched_shipment_id: shipment_id }, ...(rowId ? [{ id: rowId }] : [])],
      },
      orderBy: [{ statement: { created_at: 'desc' } }, { id: 'asc' }],
      take: TAKE,
      select: {
        id: true,
        statement: { select: { created_at: true, branch_id: true, warehouse_id: true } },
      },
    });
    const shown = [];
    for (const r of rows)
      if (await visible(r.statement)) shown.push({ id: r.id, recorded_at: r.statement.created_at });
    return shown;
  }
}
