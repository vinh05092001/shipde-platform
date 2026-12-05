import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { SettlementLineDrillDown } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { readActorPermissions } from '../carrier-address-mapping/read-actor';
import { PrismaService } from '../prisma/prisma.service';
import { RbacService } from '../rbac/rbac.service';
import { BATCH_READ_PERMISSION } from '../settlement-batches/settlement-batches.service';
import {
  grantedAccounts,
  type PeriodActor,
} from '../settlement-periods/settlement-periods.service';
import { lineDrillDown } from './batch-drill-down-view';

const forbidden = () =>
  new CanonicalApiException(403, 'FORBIDDEN', 'Bạn không có quyền với lô đối soát');
const notFound = () =>
  new CanonicalApiException(404, 'NOT_FOUND', 'Không tìm thấy dòng của lô đối soát', false);

/** D13: what the source line and its file show; raw_payload, issues and storage_path are not read. */
const SOURCE_SELECT = {
  id: true,
  row_number: true,
  status: true,
  raw_sha256: true,
  waybill: true,
  source_order_id: true,
  batch_ref: true,
  reported_on: true,
  fee_base_vnd: true,
  fee_surcharge_vnd: true,
  fee_cod_vnd: true,
  fee_insurance_vnd: true,
  fee_return_vnd: true,
  fee_vat_vnd: true,
  fee_total_vnd: true,
  import: {
    select: {
      id: true,
      revision: true,
      status: true,
      file_sha256: true,
      mapping_version: true,
      normalization_version: true,
      created_at: true,
    },
  },
} as const;

/** FEAT-REP-01 A2: from one settlement batch line to its statement row, net rule and file. */
@Injectable()
export class BatchDrillDownService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  /**
   * D10, D14: one RepeatableRead snapshot with ordinary reads. The permission and the live grants
   * are re-read first; the period (shop and grants), the batch (that period) and the line (that
   * batch) must chain, else the same 404 before any source row is read.
   */
  async drill(
    actor: PeriodActor,
    periodId: string,
    batchId: string,
    lineId: string
  ): Promise<SettlementLineDrillDown> {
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
          where: { id: batchId, period_id: period.id, merchant_id: actor.merchantId },
          select: { id: true },
        });
        if (!batch) throw notFound();
        const line = await tx.settlementLine.findFirst({
          where: { id: lineId, settlement_batch_id: batch.id, merchant_id: actor.merchantId },
          select: {
            id: true,
            row_number: true,
            waybill: true,
            cod_vnd: true,
            fee_total_vnd: true,
            import_line: { select: SOURCE_SELECT },
          },
        });
        if (!line) throw notFound();
        const promotion = await tx.carrierStatementPromotion.findFirst({
          where: { import_id: line.import_line.import.id, merchant_id: actor.merchantId },
          select: { promoted_at: true, raw_source_file_id: true },
        });
        return lineDrillDown(line, promotion);
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead }
    );
  }
}
