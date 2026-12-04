import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { OrderIngestionBatch, OrderIngestionBatchListResponse } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import { batchSummary, readsEveryBatch, rowOutcome, type HistoryQuery } from './ingest-history';
import { isUuid } from './order-input';
import { ORDER_VIEW, inScopeSnapshot, orderScopes } from './order-scope';
import { readActor } from './orders.list.service';

type Tx = Prisma.TransactionClient;

function notFound(): never {
  throw new CanonicalApiException(
    HttpStatus.NOT_FOUND,
    'RESOURCE_NOT_FOUND',
    'Không tìm thấy lô nhận đơn'
  );
}

/**
 * FEAT-SRC-02 B3: reads the stored outcomes of past ingestion batches (D27, D28). The reader's session,
 * permissions and scopes are read without row locks, in the same repeatable-read snapshot as the
 * batches, as for the order list.
 */
@Injectable()
export class OrdersIngestHistoryService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  /** The batches this reader may read: every batch of the shop, or only the reader's own (D28). */
  private async visible(
    tx: Tx,
    actor: ActorContext
  ): Promise<Prisma.OrderIngestionBatchWhereInput> {
    const { snapshot, permissions } = await readActor(tx, this.rbac, actor);
    if (!permissions.has(ORDER_VIEW))
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Bạn không có quyền xem đơn hàng');
    const merchant_id = actor.merchantId as string;
    const scopes = await orderScopes(tx, snapshot, permissions);
    return readsEveryBatch(scopes) ? { merchant_id } : { merchant_id, ingested_by: actor.userId };
  }

  async list(
    actor: ActorContext,
    query: HistoryQuery,
    correlationId: string
  ): Promise<OrderIngestionBatchListResponse> {
    const rows = await inScopeSnapshot(this.db, async (tx) =>
      tx.orderIngestionBatch.findMany({
        where: await this.visible(tx, actor),
        orderBy: [{ ingested_at: 'desc' }, { id: 'desc' }],
        skip: (query.page - 1) * query.page_size,
        take: query.page_size + 1,
      })
    );
    return {
      data: rows.slice(0, query.page_size).map(batchSummary),
      meta: {
        correlation_id: correlationId,
        page: query.page,
        page_size: query.page_size,
        has_more: rows.length > query.page_size,
      },
    };
  }

  /** One batch with its rows. Another shop's, another sender's (for a scoped reader) or none: 404. */
  async detail(actor: ActorContext, batchId: string, correlationId: string) {
    const batch = await inScopeSnapshot(this.db, async (tx) => {
      const where = await this.visible(tx, actor);
      if (!isUuid(batchId)) return null;
      return tx.orderIngestionBatch.findFirst({
        where: { ...where, id: batchId.toLowerCase() },
        include: { rows: { orderBy: { row_no: 'asc' } } },
      });
    });
    if (!batch) notFound();
    const data: OrderIngestionBatch = { ...batchSummary(batch), rows: batch.rows.map(rowOutcome) };
    return { data, meta: { correlation_id: correlationId } };
  }
}
