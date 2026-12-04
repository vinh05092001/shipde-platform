import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { ShipmentFindings } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { isUuid } from '../orders/order-input';
import { inScopeSnapshot, orderInScope, orderOrigin, orderScopes } from '../orders/order-scope';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import { readTrackingActor } from '../tracking/tracking-actor';
import { FINDING_TYPES, MAX_FINDINGS, shipmentFindings } from './findings-view';

/** RBAC matrix "Run/review audit", the permission the COD ledger uses; no new permission (D1). */
export const FINDINGS_PERMISSION = 'reconciliation:run_review_audit';

const SHIPMENT_SELECT = {
  id: true,
  tracking_code: true,
  order_code: true,
  carrier_code: true,
  branch_id: true,
  warehouse_id: true,
  declared_weight_g: true,
  charged_weight_g: true,
  quoted_fee: true,
  charged_fee: true,
  cod_amount: true,
  cod_collected: true,
} as const;

const FINDING_SELECT = {
  id: true,
  type: true,
  amount: true,
  status: true,
  created_at: true,
  resolved_at: true,
  statement_row_id: true,
} as const;

const ROW_SELECT = {
  id: true,
  statement_id: true,
  line_number: true,
  tracking_code: true,
  fee_type: true,
  charged_weight_g: true,
  charged_fee: true,
  cod_collected: true,
  matched_shipment_id: true,
  statement: { select: { merchant_id: true } },
} as const;

const notFound = () =>
  new CanonicalApiException(HttpStatus.NOT_FOUND, 'RESOURCE_NOT_FOUND', 'Không tìm thấy vận đơn');

/** FEAT-AUD-07 A1: every audit finding recorded for one waybill, each with its rule and evidence. */
@Injectable()
export class FindingsService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  /**
   * One RepeatableRead snapshot (retried on serialization aborts): the session, permission and
   * scope re-check, the shipment, its findings and their cited rows are read together, so a
   * revocation or a finding landing mid-request cannot mix two states. Ordinary reads only (D1).
   */
  async read(actor: ActorContext, id: string): Promise<ShipmentFindings> {
    const view = await inScopeSnapshot(this.db, (tx) => this.snapshot(tx, actor, id));
    // Foreign, missing, out-of-scope and malformed ids are refused alike (D2).
    if (!view) throw notFound();
    return view;
  }

  private async snapshot(tx: Prisma.TransactionClient, sessionActor: ActorContext, id: string) {
    // Every SessionGuard rule, the tenant-pinned user (platform sessions refused) and the permission.
    const { actor, permissions: permSet } = await readTrackingActor(
      tx,
      this.rbac,
      sessionActor,
      FINDINGS_PERMISSION
    );
    const merchant_id = actor.merchantId;
    if (!isUuid(id)) return null;
    const shipment = await tx.shipment.findFirst({
      where: { id: id.toLowerCase(), merchant_id },
      select: SHIPMENT_SELECT,
    });
    if (!shipment) return null;
    // D2: the merged order read rule on the shipment's own branch and warehouse (as FEAT-TRK-04).
    const scopes = await orderScopes(tx, actor, permSet);
    if (!orderInScope(scopes, await orderOrigin(tx, merchant_id, shipment))) return null;
    // Pinned twice to this shop: the finding's own tenant and its shipment's tenant; audit types only.
    const where = {
      merchant_id,
      shipment_id: shipment.id,
      shipment: { merchant_id },
      type: { in: [...FINDING_TYPES] },
    };
    const records = await tx.discrepancy.findMany({
      where,
      orderBy: [{ created_at: 'asc' }, { id: 'asc' }],
      take: MAX_FINDINGS,
      select: FINDING_SELECT,
    });
    const total = await tx.discrepancy.count({ where });
    // D2: cited rows are read only through a statement of this shop, so another shop's figures
    // never leave the database (a nested relation select cannot carry that filter).
    const rowIds = [
      ...new Set(records.flatMap((r) => (r.statement_row_id ? [r.statement_row_id] : []))),
    ];
    const rows = rowIds.length
      ? await tx.statementRow.findMany({
          where: { id: { in: rowIds }, statement: { merchant_id } },
          select: ROW_SELECT,
        })
      : [];
    const byId = new Map(rows.map((row) => [row.id, row]));
    const cited = records.map(({ statement_row_id, ...r }) => ({
      ...r,
      statement_row: (statement_row_id && byId.get(statement_row_id)) || null,
    }));
    return shipmentFindings(merchant_id, shipment, cited, total);
  }
}
