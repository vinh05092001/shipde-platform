import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import { auditCorrelationId } from '../audit/audit-correlation';
import { inScopeSnapshot } from '../orders/order-scope';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import {
  authorize,
  draftView,
  notFound,
  orderAccess,
  scopeForbidden,
} from './shipment-draft-access';
import { safeVnd } from './shipment-draft-history';
import { discardInput, draftListQuery, type DraftListQuery } from './shipment-draft-lifecycle';
import { draftAudit, draftViewById, findDraft } from './shipment-draft-store';

type Tx = Prisma.TransactionClient;

function conflict(code: string, message: string, extra?: object): never {
  throw new CanonicalApiException(409, code, message, false, 'RELOAD_DRAFT', undefined, undefined, {
    ...extra,
  });
}

function orderNotFound(): never {
  throw new CanonicalApiException(404, 'RESOURCE_NOT_FOUND', 'Không tìm thấy đơn hàng');
}

/** FEAT-SHP-01 Slice A2b: discard a draft and list the drafts of one order (AC-SHP-01-08, D12). */
@Injectable()
export class ShipmentDraftLifecycleService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  /**
   * DRAFT → DISCARDED in one repeatable-read snapshot: permission, then the body, then the draft
   * under the order read rule (one 404) and the write rule (403). A draft already discarded answers
   * 200 again without a second audit row, so a retry is safe without a key; any other status is
   * 409 SHIPMENT_NOT_EDITABLE and a stale `version` is 409 VERSION_CONFLICT. The conditional claim
   * on (id, version, DRAFT) lets exactly one of a discard, a save and a create command win.
   */
  async discard(actor: ActorContext, id: string, body: unknown, cid: string) {
    const merchant_id = actor.merchantId;
    const view = await inScopeSnapshot(this.db, async (tx: Tx) => {
      const scopes = await authorize(this.rbac, tx, actor);
      const input = discardInput(body);
      const draft = await findDraft(tx, merchant_id, id);
      const access = draft ? await orderAccess(tx, merchant_id, scopes, draft.order) : 'none';
      if (!draft || access === 'none') notFound();
      if (access !== 'write') scopeForbidden();
      if (draft.status === 'DISCARDED') return draftViewById(tx, merchant_id, draft.id);
      if (draft.status !== 'DRAFT')
        conflict('SHIPMENT_NOT_EDITABLE', 'Bản nháp đã được gửi tạo vận đơn, không hủy được');
      if (draft.version !== input.version)
        conflict('VERSION_CONFLICT', 'Bản nháp đã được người khác lưu', {
          current_version: draft.version,
        });
      const claimed = await tx.shipmentDraft.updateMany({
        where: { id: draft.id, merchant_id, version: draft.version, status: 'DRAFT' },
        data: { status: 'DISCARDED', updated_by: actor.userId, updated_at: new Date() },
      });
      if (claimed.count !== 1) conflict('VERSION_CONFLICT', 'Bản nháp đã được người khác lưu');
      await draftAudit(tx, actor, 'SHIPMENT_DRAFT_DISCARD', draft.id, {
        correlation_id: auditCorrelationId(cid),
        source_order_id: draft.order_id,
        version: draft.version,
      });
      return draftViewById(tx, merchant_id, draft.id);
    });
    return { data: view, meta: { correlation_id: cid } };
  }

  /**
   * Every draft of one source order, newest first, each at its current version. Permission first,
   * then the query (400), then the order under its read rule: a foreign, missing or out-of-scope
   * order is one 404. Reads write no audit row.
   */
  async listForOrder(actor: ActorContext, query: DraftListQuery, cid: string) {
    const merchant_id = actor.merchantId;
    const result = await inScopeSnapshot(this.db, async (tx: Tx) => {
      const scopes = await authorize(this.rbac, tx, actor);
      const input = draftListQuery(query);
      const order = await tx.order.findFirst({
        where: { id: input.source_order_id, merchant_id },
        select: { id: true, branch_id: true, warehouse_id: true },
      });
      if (!order || (await orderAccess(tx, merchant_id, scopes, order)) === 'none') return null;
      const where = { merchant_id, order_id: order.id };
      const drafts = await tx.shipmentDraft.findMany({
        where,
        orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
        skip: (input.page - 1) * input.page_size,
        take: input.page_size,
      });
      const total = await tx.shipmentDraft.count({ where });
      const versions = drafts.length
        ? await tx.shipmentDraftVersion.findMany({
            where: { merchant_id, OR: drafts.map((d) => ({ draft_id: d.id, version: d.version })) },
          })
        : [];
      const data = drafts.map((draft) => {
        const row = versions.find((v) => v.draft_id === draft.id && v.version === draft.version);
        // The pointer and its version row are written in one transaction; a gap is a data fault.
        if (!row) throw new Error('shipment draft version missing');
        safeVnd(row.declared_value_vnd);
        safeVnd(row.cod_vnd);
        return draftView(draft, row);
      });
      return { data, page: input.page, page_size: input.page_size, total };
    });
    if (!result) orderNotFound();
    const { data, ...paging } = result;
    return { data, meta: { correlation_id: cid, ...paging } };
  }
}
