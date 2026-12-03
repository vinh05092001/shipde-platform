import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { isUuid } from '../orders/order-input';
import { inScopeSnapshot } from '../orders/order-scope';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import { authorize, notFound, orderAccess } from './shipment-draft-access';
import { historyPage, versionView } from './shipment-draft-history';

type Tx = Prisma.TransactionClient;
export type HistoryQuery = { page?: unknown; page_size?: unknown };

/** FEAT-SHP-01 Slice A2a: the saved versions of one draft, newest first (AC-SHP-01-08, D11). */
@Injectable()
export class ShipmentDraftHistoryService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  /**
   * One repeatable-read snapshot decides the answer: permission and scopes first (403 before any
   * input is judged), then paging (400), then the draft under the order read rule, where foreign,
   * missing, malformed and out-of-scope ids are one 404, then the page of versions and their count.
   * The pointer and the version rows are written in one transaction, so the snapshot never sees a
   * version the draft does not yet point to.
   */
  async versions(actor: ActorContext, id: string, query: HistoryQuery, cid: string) {
    const merchant_id = actor.merchantId;
    const result = await inScopeSnapshot(this.db, async (tx: Tx) => {
      const scopes = await authorize(this.rbac, tx, actor);
      const paging = historyPage(query.page, query.page_size);
      const draft = isUuid(id)
        ? await tx.shipmentDraft.findFirst({
            where: { id: id.toLowerCase(), merchant_id },
            select: {
              id: true,
              version: true,
              order: { select: { branch_id: true, warehouse_id: true } },
            },
          })
        : null;
      if (!draft || (await orderAccess(tx, merchant_id, scopes, draft.order)) === 'none')
        return null;
      const where = { draft_id: draft.id, merchant_id };
      const rows = await tx.shipmentDraftVersion.findMany({
        where,
        orderBy: { version: 'desc' },
        skip: (paging.page - 1) * paging.page_size,
        take: paging.page_size,
      });
      const total = await tx.shipmentDraftVersion.count({ where });
      return { rows, paging, total, current_version: draft.version };
    });
    if (!result) notFound();
    return {
      data: result.rows.map(versionView),
      meta: {
        correlation_id: cid,
        ...result.paging,
        total: result.total,
        current_version: result.current_version,
      },
    };
  }
}
