import { Inject, Injectable } from '@nestjs/common';
import { Prisma, type SettlementBatch as BatchRow } from '@prisma/client';
import type { SettlementBatch } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { readActorPermissions } from '../carrier-address-mapping/read-actor';
import { PrismaService } from '../prisma/prisma.service';
import { RbacService } from '../rbac/rbac.service';
import {
  grantedAccounts,
  type PeriodActor,
} from '../settlement-periods/settlement-periods.service';
import { lockBatchReference } from '../settlement-periods/closed-period-guard';
import { isUuid } from '../settlement-periods/period-input';
import {
  bankStatusFor,
  toVnd,
  type BankMatchInput,
  type BatchInput,
  type BatchListInput,
  type CarrierTransferStatus,
} from './batch-input';
import { readBatchReceipts, readPeriodTotals } from './batch-totals';

/** D5: carrier data (batch and its transfer report) is "Import settlement/bank". */
export const BATCH_CARRIER_PERMISSION = 'reconciliation:import_settlement_bank';
/** D5: the bank dimension is "Allocate bank receipt". */
export const BATCH_BANK_PERMISSION = 'reconciliation:allocate_bank_receipt';
/** D5: reading batches is "Run/review audit", like reading periods. */
export const BATCH_READ_PERMISSION = 'reconciliation:run_review_audit';

type Tx = Prisma.TransactionClient;
const RC = { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted };

const forbidden = () =>
  new CanonicalApiException(403, 'FORBIDDEN', 'Bạn không có quyền với lô đối soát');
const notFound = () =>
  new CanonicalApiException(404, 'NOT_FOUND', 'Không tìm thấy lô đối soát', false);
const conflict = (code: string, message: string) =>
  new CanonicalApiException(409, code, message, false);

function toBatch(row: BatchRow, receipt: bigint | null): SettlementBatch {
  const carrier = toVnd(row.carrier_reported_amount_vnd);
  const received = receipt === null ? null : toVnd(receipt);
  const observation = row.bank_received_amount_vnd;

  return {
    id: row.id,
    period_id: row.period_id,
    carrier_account_id: row.carrier_account_id,
    external_batch_ref: row.external_batch_ref,
    carrier_reported_amount_vnd: carrier,
    carrier_reported_waybill_count: row.carrier_reported_waybill_count,
    carrier_transfer_status: row.carrier_transfer_status as CarrierTransferStatus,
    carrier_reported_on: row.carrier_reported_on?.toISOString().slice(0, 10) ?? null,
    bank_status: bankStatusFor(carrier, received),
    bank_received_amount_vnd: received,
    bank_observed_amount_vnd: observation === null ? null : toVnd(observation),
    bank_observation_version: row.bank_observation_version,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

/** FEAT-BAT-02 A1: settlement batches whose carrier and bank statuses change independently. */
@Injectable()
export class SettlementBatchesService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  /**
   * D6: READ COMMITTED. The grant is re-read under row locks, then the shop's period row is locked
   * FOR SHARE: batch writes in one period run alongside each other, but a period close
   * (FEAT-BAT-03, which must lock the period row for update) waits for them. D10: a period whose
   * carrier account is outside the actor's live account and warehouse grants is the same 404 as a
   * foreign or unknown one, checked before the lock. The caller decides when a closed period is 409.
   * FEAT-BAT-03 D11: a registration names its batch reference, whose lock is taken before the
   * period row, the same order as the allocation writers, which take it before their period lock.
   */
  private async lockPeriod(
    tx: Tx,
    actor: PeriodActor,
    periodId: string,
    permission: string,
    batchRef?: string
  ) {
    const { permSet } = await this.rbac.lockAndAuthorizeActor(tx, actor, []);
    if (!permSet.has(permission)) throw forbidden();
    const scope = await grantedAccounts(tx, actor);
    const visible = await tx.auditPeriod.findFirst({
      where: { id: periodId, merchant_id: actor.merchantId, carrier_account: { is: scope } },
      select: { id: true, carrier_account_id: true },
    });
    if (!visible) throw notFound();
    if (batchRef !== undefined)
      await lockBatchReference(tx, actor.merchantId, visible.carrier_account_id, batchRef);
    const [period] = await tx.$queryRaw<{ carrier_account_id: string; status: string }[]>`
      SELECT carrier_account_id, status FROM audit_periods
      WHERE id = ${periodId}::uuid AND merchant_id = ${actor.merchantId}::uuid
      FOR SHARE`;
    if (!period) throw notFound();
    return period;
  }

  private assertOpen(period: { status: string }) {
    if (period.status !== 'OPEN') throw conflict('PERIOD_CLOSED', 'Kỳ đối soát đã đóng');
  }

  /**
   * A batch write: the batch must belong to the period (else the canonical 404, AC-BAT-02-04)
   * before a closed period is 409, so a wrong-period id never reads as a closed period.
   */
  private async lockBatchInOpenPeriod(
    tx: Tx,
    actor: PeriodActor,
    periodId: string,
    batchId: string,
    permission: string
  ) {
    const period = await this.lockPeriod(tx, actor, periodId, permission);
    const row = await this.lockBatch(tx, actor, periodId, batchId);
    this.assertOpen(period);
    return row;
  }

  /** Locks one batch of the period FOR UPDATE, so the two dimensions never race each other. */
  private async lockBatch(tx: Tx, actor: PeriodActor, periodId: string, batchId: string) {
    const [locked] = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM settlement_batches
      WHERE id = ${batchId}::uuid AND period_id = ${periodId}::uuid
        AND merchant_id = ${actor.merchantId}::uuid
      FOR UPDATE`;
    if (!locked) throw notFound();
    return tx.settlementBatch.findFirstOrThrow({
      where: { id: batchId, merchant_id: actor.merchantId },
    });
  }

  private async view(tx: Tx, row: BatchRow): Promise<SettlementBatch> {
    const receipts = await readBatchReceipts(tx, row.merchant_id, row.period_id, [row.id]);
    return toBatch(row, receipts.get(row.id) ?? null);
  }

  // D8: structured fields; the correlation ID only when it is a UUID; no batch reference.
  private audit(
    tx: Tx,
    actor: PeriodActor,
    action: string,
    view: SettlementBatch,
    corr: string,
    observation?: { previous: number | null; reason: string }
  ) {
    const correlation = isUuid(corr) ? corr : null;
    return tx.auditLog.create({
      data: {
        merchant_id: actor.merchantId,
        user_id: actor.userId,
        actor: actor.userId,
        action: `settlement_batch.${action}`,
        entity_type: 'settlement_batch',
        entity_id: view.id,
        ...(observation && {
          old_value: { bank_observed_amount_vnd: observation.previous },
        }),
        new_value: {
          correlation_id: correlation,
          period_id: view.period_id,
          carrier_transfer_status: view.carrier_transfer_status,
          bank_status: view.bank_status,
          ...(observation && { bank_observed_amount_vnd: view.bank_observed_amount_vnd }),
        },
        reason: observation?.reason ?? (correlation ? `correlation_id:${correlation}` : null),
      },
    });
  }

  /** Registers a carrier batch in an open period: NOT_REPORTED and NO_DATA (D2). */
  async create(actor: PeriodActor, periodId: string, input: BatchInput, corr: string) {
    try {
      return await this.db.$transaction(async (tx) => {
        const period = await this.lockPeriod(
          tx,
          actor,
          periodId,
          BATCH_CARRIER_PERMISSION,
          input.external_batch_ref
        );
        this.assertOpen(period);
        const row = await tx.settlementBatch.create({
          data: {
            merchant_id: actor.merchantId,
            period_id: periodId,
            carrier_account_id: period.carrier_account_id,
            external_batch_ref: input.external_batch_ref,
            carrier_reported_amount_vnd: BigInt(input.carrier_reported_amount_vnd),
            carrier_reported_waybill_count: input.carrier_reported_waybill_count,
            created_by: actor.userId,
          },
        });
        const view = await this.view(tx, row);
        await this.audit(tx, actor, 'registered', view, corr);
        return view;
      }, RC);
    } catch (err) {
      // D4: one batch reference per carrier account across all its periods.
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002')
        throw conflict('BATCH_EXISTS', 'Mã lô đã tồn tại cho tài khoản hãng này');
      throw err;
    }
  }

  /**
   * Carrier dimension (D3): NOT_REPORTED → REPORTED with the report day. The bank columns are not
   * written. Repeating the same day returns the batch unchanged; another day is 409.
   */
  async reportTransfer(
    actor: PeriodActor,
    periodId: string,
    batchId: string,
    reportedOn: Date,
    corr: string
  ) {
    return this.db.$transaction(async (tx) => {
      const row = await this.lockBatchInOpenPeriod(
        tx,
        actor,
        periodId,
        batchId,
        BATCH_CARRIER_PERMISSION
      );
      if (row.carrier_transfer_status === 'REPORTED') {
        if (row.carrier_reported_on?.getTime() === reportedOn.getTime()) return this.view(tx, row);
        throw conflict('ALREADY_REPORTED', 'Hãng đã báo chuyển tiền cho lô này');
      }
      const updated = await tx.settlementBatch.update({
        where: { id: row.id, merchant_id: actor.merchantId },
        data: {
          carrier_transfer_status: 'REPORTED',
          carrier_reported_on: reportedOn,
          updated_at: new Date(),
        },
      });
      const view = await this.view(tx, updated);
      await this.audit(tx, actor, 'carrier_transfer_reported', view, corr);
      return view;
    }, RC);
  }

  /** Records only an unverified observation. Compare its version after the batch lock. */
  async recordBankMatch(
    actor: PeriodActor,
    periodId: string,
    batchId: string,
    input: BankMatchInput,
    corr: string
  ) {
    return this.db.$transaction(async (tx) => {
      const row = await this.lockBatchInOpenPeriod(
        tx,
        actor,
        periodId,
        batchId,
        BATCH_BANK_PERMISSION
      );
      if (row.bank_observation_version !== input.expected_version)
        throw conflict('VERSION_CONFLICT', 'Số nhập tay đã thay đổi. Hãy tải lại lô đối soát');
      const received = input.received_amount_vnd;
      if (row.bank_received_amount_vnd === BigInt(received)) return this.view(tx, row);
      // Maintain the legacy DB CHECK (also used by statement promotion), not the public bank status.
      const status = bankStatusFor(toVnd(row.carrier_reported_amount_vnd), received);
      const updated = await tx.settlementBatch.update({
        where: { id: row.id, merchant_id: actor.merchantId },
        data: {
          bank_status: status,
          bank_received_amount_vnd: BigInt(received),
          bank_observation_version: { increment: 1 },
          updated_at: new Date(),
        },
      });
      const view = await this.view(tx, updated);
      const before = row.bank_received_amount_vnd;
      await this.audit(tx, actor, 'bank_match_recorded', view, corr, {
        previous: before === null ? null : toVnd(before),
        reason: input.reason,
      });
      return view;
    }, RC);
  }

  /**
   * Read-only: grants, rows and period totals in one RepeatableRead snapshot with ordinary reads
   * (no locks). FEAT-BAT-01 D13: a period whose carrier account is outside the actor's grants is
   * the same 404 as a foreign or unknown one. D12: the totals cover every batch, not the page.
   */
  async list(actor: PeriodActor, periodId: string, q: BatchListInput) {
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
        const rows = await tx.settlementBatch.findMany({
          where: { merchant_id: actor.merchantId, period_id: periodId },
          orderBy: [{ created_at: 'desc' }, { id: 'asc' }],
          skip: (q.page - 1) * q.page_size,
          take: q.page_size,
        });
        const totals = await readPeriodTotals(tx, actor.merchantId, periodId);
        const receipts = await readBatchReceipts(
          tx,
          actor.merchantId,
          periodId,
          rows.map((r) => r.id)
        );
        return { data: rows.map((r) => toBatch(r, receipts.get(r.id) ?? null)), totals };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead }
    );
  }
}
