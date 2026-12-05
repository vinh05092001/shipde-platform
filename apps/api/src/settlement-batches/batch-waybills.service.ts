import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import { readActorPermissions } from '../carrier-address-mapping/read-actor';
import { PrismaService } from '../prisma/prisma.service';
import { RbacService } from '../rbac/rbac.service';
import {
  grantedAccounts,
  type PeriodActor,
} from '../settlement-periods/settlement-periods.service';
import type { BatchListInput } from './batch-input';
import { lineTotals, toWaybill } from './batch-waybills';
import { BATCH_READ_PERMISSION } from './settlement-batches.service';

const forbidden = () =>
  new CanonicalApiException(403, 'FORBIDDEN', 'Bạn không có quyền với lô đối soát');
const notFound = () =>
  new CanonicalApiException(404, 'NOT_FOUND', 'Không tìm thấy lô đối soát', false);

/** FEAT-BAT-01 A3: a batch's member waybills with whole-batch line totals and the control flag. */
@Injectable()
export class BatchWaybillsService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  /**
   * Read-only, one RepeatableRead snapshot with ordinary reads (no locks). D18: live grants are
   * re-read; a period outside the actor's account and warehouse grants, another shop's period or
   * batch, or a batch of another period is the same 404 before any line is read. D17: the totals
   * aggregate every line of the batch, the page only its slice.
   */
  async list(actor: PeriodActor, periodId: string, batchId: string, q: BatchListInput) {
    return this.db.$transaction(
      async (tx) => {
        const permissions = await readActorPermissions(tx, this.rbac, actor);
        if (!permissions.has(BATCH_READ_PERMISSION)) throw forbidden();
        const scope = await grantedAccounts(tx, actor);
        const period = await tx.auditPeriod.findFirst({
          where: { id: periodId, merchant_id: actor.merchantId, carrier_account: { is: scope } },
          select: { id: true },
        });
        if (!period) throw notFound();
        const batch = await tx.settlementBatch.findFirst({
          where: { id: batchId, period_id: periodId, merchant_id: actor.merchantId },
          select: {
            id: true,
            carrier_reported_amount_vnd: true,
            carrier_reported_waybill_count: true,
          },
        });
        if (!batch) throw notFound();
        const where = { merchant_id: actor.merchantId, settlement_batch_id: batch.id };
        const agg = await tx.settlementLine.aggregate({
          where,
          _count: { _all: true },
          _sum: { cod_vnd: true, fee_total_vnd: true },
        });
        const rows = await tx.settlementLine.findMany({
          where,
          orderBy: [{ row_number: 'asc' }, { id: 'asc' }],
          skip: (q.page - 1) * q.page_size,
          take: q.page_size,
          select: { id: true, row_number: true, waybill: true, cod_vnd: true, fee_total_vnd: true },
        });
        const totals = lineTotals(
          { count: agg._count._all, cod: agg._sum.cod_vnd, fee: agg._sum.fee_total_vnd },
          {
            reported: batch.carrier_reported_amount_vnd,
            statedCount: batch.carrier_reported_waybill_count,
          }
        );
        return { data: rows.map(toWaybill), totals };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead }
    );
  }
}
