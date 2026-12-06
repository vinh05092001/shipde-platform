import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { CarrierStatementPromotion } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { accountScope } from '../carrier-accounts/carrier-account-scope';
import { sweepMissingStatementsAfterCommit } from '../missing-statements/missing-statement-sweep';
import { PrismaService } from '../prisma/prisma.service';
import { RbacService } from '../rbac/rbac.service';
import { bankStatusFor, toVnd } from '../settlement-batches/batch-input';
import { lockBatchReference } from '../settlement-periods/closed-period-guard';
import { IMPORT_PERMISSION, type StatementActor } from './carrier-statements.service';
import { invalid, UUID } from './statement-input';
import {
  conflict,
  groupLines,
  type HeldBatch,
  planBatches,
  promotedBatch,
} from './statement-promotion-plan';
import { storedPromotion } from './statement-promotion-http';
import { corrupt, storedJson } from './statement-read-views';

type Tx = Prisma.TransactionClient;

const notFound = (): never => {
  throw new CanonicalApiException(404, 'RESOURCE_NOT_FOUND', 'Không tìm thấy bảng kê');
};
const periodNotFound = () =>
  invalid([{ field: 'period_id', code: 'NOT_FOUND', message: 'Không tìm thấy kỳ đối soát' }]);

/** FEAT-IMP-04 A3: promote a STAGED statement into settlement batches and lines (D22-D28). */
@Injectable()
export class StatementPromotionService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  async promote(actor: StatementActor, importId: string, periodId: string, corr: string) {
    try {
      const result = await this.db.$transaction(
        (tx) => this.run(tx, actor, importId, periodId, corr),
        {
          isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
          maxWait: 10_000,
          timeout: 120_000,
        }
      );
      if (result.sweepScope) void sweepMissingStatementsAfterCommit(this.db, result.sweepScope);
      return { created: result.created, data: result.data };
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        throw new CanonicalApiException(
          409,
          'CONFLICT',
          'Bảng kê vừa được chuyển, hãy thử lại',
          true
        );
      }
      throw err;
    }
  }

  async run(tx: Tx, actor: StatementActor, importId: string, periodId: string, corr: string) {
    const { merchantId, userId } = actor;
    // D23: the A1 shop lock serializes uploads and promotions; then the grant is re-read.
    await tx.$queryRaw`SELECT id FROM merchants WHERE id = ${merchantId}::uuid FOR NO KEY UPDATE`;
    await this.rbac.lockAndAuthorizeActor(tx, actor, [IMPORT_PERMISSION]);
    const statement = await this.findImport(tx, actor, importId);
    const done = await tx.carrierStatementPromotion.findFirst({
      where: { import_id: statement.id, merchant_id: merchantId },
      select: { id: true, period_id: true },
    });
    if (done) {
      if (done.period_id !== periodId) conflict('ALREADY_PROMOTED', 'Bảng kê đã được chuyển');
      return { created: false, data: await this.stored(tx, merchantId, done.id) };
    }
    if (statement.status !== 'STAGED') {
      conflict('IMPORT_NOT_STAGED', 'Bảng kê bị chặn, không thể chuyển thành lô đối soát');
    }
    const lines = await tx.carrierStatementImportLine.findMany({
      where: { import_id: statement.id, merchant_id: merchantId },
      orderBy: { row_number: 'asc' },
      select: {
        row_number: true,
        status: true,
        waybill: true,
        batch_ref: true,
        cod_vnd: true,
        fee_total_vnd: true,
      },
    });
    // FEAT-BAT-03 D11: every reference this import attaches to the period is locked, in sorted order,
    // before the period row, so a money writer that found no batch for it has committed first or
    // waits for this promotion and then sees the batch and its period.
    const refs = [...new Set(lines.map((l) => l.batch_ref).filter((r): r is string => !!r))].sort();
    for (const ref of refs) {
      await lockBatchReference(tx, merchantId, statement.carrier_account_id, ref);
    }
    const [period] = await tx.$queryRaw<{ carrier_account_id: string; status: string }[]>`
      SELECT carrier_account_id, status FROM audit_periods
      WHERE id = ${periodId}::uuid AND merchant_id = ${merchantId}::uuid
      FOR SHARE`;
    if (!period || period.carrier_account_id !== statement.carrier_account_id) periodNotFound();
    if (period.status !== 'OPEN') conflict('PERIOD_CLOSED', 'Kỳ đối soát đã đóng');
    const groups = groupLines(lines);
    const held = await this.lockHeld(tx, merchantId, statement.carrier_account_id, groups);
    const plans = planBatches(groups, held, statement.revision, periodId);
    const now = new Date();
    const batches = [];
    for (const plan of plans) {
      const amount = plan.net_vnd;
      let batchId: string;
      if (plan.held) {
        batchId = plan.held.id;
        await tx.settlementLine.deleteMany({
          where: { merchant_id: merchantId, settlement_batch_id: batchId },
        });
        const received = plan.held.bank_received_amount_vnd;
        // D25: the bank status follows the stored bank total against the new control amount.
        const bankStatus = bankStatusFor(toVnd(amount), received === null ? null : toVnd(received));
        await tx.settlementBatch.update({
          where: { id: batchId, merchant_id: merchantId },
          data: {
            carrier_reported_amount_vnd: amount,
            bank_status: bankStatus,
            source_import_id: statement.id,
            updated_at: now,
          },
        });
      } else {
        const row = await tx.settlementBatch.create({
          data: {
            merchant_id: merchantId,
            period_id: periodId,
            carrier_account_id: statement.carrier_account_id,
            external_batch_ref: plan.batch_ref,
            carrier_reported_amount_vnd: amount,
            source_import_id: statement.id,
            created_by: userId,
          },
          select: { id: true },
        });
        batchId = row.id;
      }
      await tx.settlementLine.createMany({
        data: plan.lines.map((l) => ({
          merchant_id: merchantId,
          settlement_batch_id: batchId,
          import_id: statement.id,
          ...l,
        })),
      });
      batches.push(promotedBatch(plan, batchId));
    }
    // D27: the FEAT-IMP-01 raw file of the same bytes, found by checksum, never named by the client.
    const raw = await tx.rawSourceFile.findFirst({
      where: {
        merchant_id: merchantId,
        source_type: 'CARRIER_STATEMENT',
        sha256: statement.file_sha256,
      },
      select: { id: true },
    });
    const data: CarrierStatementPromotion = {
      import_id: statement.id,
      revision: statement.revision,
      period_id: periodId,
      raw_source_file_id: raw?.id ?? null,
      promoted_by: userId,
      promoted_at: now.toISOString(),
      batches,
    };
    await tx.carrierStatementPromotion.create({
      data: {
        merchant_id: merchantId,
        import_id: statement.id,
        period_id: periodId,
        raw_source_file_id: data.raw_source_file_id,
        result: data as unknown as Prisma.InputJsonObject,
        promoted_by: userId,
        promoted_at: now,
      },
    });
    // D28: structured audit; no batch reference, waybill or amount.
    const superseded = batches.filter((b) => b.outcome === 'SUPERSEDED').length;
    await tx.auditLog.create({
      data: {
        merchant_id: merchantId,
        user_id: userId,
        actor: userId,
        action: 'carrier_statement_import.promoted',
        entity_type: 'carrier_statement_import',
        entity_id: statement.id,
        new_value: {
          revision: statement.revision,
          period_id: periodId,
          batches_created: batches.length - superseded,
          batches_superseded: superseded,
          line_count: lines.length,
          source_file_linked: data.raw_source_file_id !== null,
        },
        reason: UUID.test(corr) ? `correlation_id:${corr}` : null,
      },
    });
    return {
      created: true,
      data,
      sweepScope: { merchant_id: merchantId, carrier_account_id: statement.carrier_account_id },
    };
  }

  /** D23: unknown, malformed, foreign and out-of-grant imports are the same 404. */
  private async findImport(tx: Tx, actor: StatementActor, importId: string) {
    if (!UUID.test(importId)) notFound();
    const user = await tx.user.findFirst({
      where: { id: actor.userId, merchant_id: actor.merchantId },
      select: {
        role: true,
        custom_role_id: true,
        store_scopes: true,
        warehouse_scopes: true,
        carrier_account_scopes: true,
      },
    });
    if (!user || user.role === 'PLATFORM_ADMIN') notFound();
    const { role, custom_role_id, ...grants } = user!;
    const scope = accountScope({ owner: role === 'OWNER' && !custom_role_id, ...grants });
    const statement = await tx.carrierStatementImport.findFirst({
      where: {
        id: importId.toLowerCase(),
        merchant_id: actor.merchantId,
        carrier_account: { is: scope },
      },
      select: {
        id: true,
        carrier_account_id: true,
        revision: true,
        status: true,
        file_sha256: true,
      },
    });
    return statement ?? notFound();
  }

  /** D23/D25: every batch already holding one of the references, locked for update. */
  private async lockHeld(
    tx: Tx,
    merchantId: string,
    accountId: string,
    groups: { batch_ref: string }[]
  ): Promise<HeldBatch[]> {
    const refs = groups.map((g) => g.batch_ref);
    return tx.$queryRaw<HeldBatch[]>`
      SELECT b.id, b.external_batch_ref, b.period_id, b.source_import_id,
             i.revision AS source_revision, b.bank_received_amount_vnd
      FROM settlement_batches b
      LEFT JOIN carrier_statement_imports i
        ON i.id = b.source_import_id AND i.merchant_id = b.merchant_id
      WHERE b.merchant_id = ${merchantId}::uuid AND b.carrier_account_id = ${accountId}::uuid
        AND b.external_batch_ref = ANY(${refs}::text[])
      FOR UPDATE OF b`;
  }

  /** D26: the stored result re-read as text in the same transaction, decoded strictly. */
  private async stored(tx: Tx, merchantId: string, id: string) {
    const [row] = await tx.$queryRaw<{ result: string }[]>`
      SELECT result::text AS result FROM carrier_statement_promotions
      WHERE id = ${id}::uuid AND merchant_id = ${merchantId}::uuid`;
    return storedPromotion(storedJson(row?.result ?? corrupt()));
  }
}
