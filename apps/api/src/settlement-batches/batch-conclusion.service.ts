import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import { assertLiveSession, BILLING_PERMISSION } from '../billing/billing.service';
import { billableCandidates } from '../billing/billable-plan';
import { readActorPermissions } from '../carrier-address-mapping/read-actor';
import { inScopeSnapshot, orderInScope, orderOrigins, orderScopes } from '../orders/order-scope';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import { lockBatchReference } from '../settlement-periods/closed-period-guard';
import {
  grantedAccounts,
  type PeriodActor,
} from '../settlement-periods/settlement-periods.service';

type Tx = Prisma.TransactionClient;
type Key = { merchant_id: string; batch_id: string; import_id: string };
type Receipt = { id: string; import_id: string; concluded_at: Date; recorded_count: number };
type SourceRow = {
  line_id: string;
  row_number: number;
  line_status: string;
  match_id: string | null;
  match_status: string | null;
  match_rule: string | null;
  shipment_id: string | null;
  tracking_code: string | null;
  branch_id: string | null;
  warehouse_id: string | null;
};

function forbidden(): never {
  throw new CanonicalApiException(403, 'FORBIDDEN', 'Bạn không có quyền kết luận đối soát');
}

function notFound(): never {
  throw new CanonicalApiException(404, 'RESOURCE_NOT_FOUND', 'Không tìm thấy lô đối soát');
}

function conflict(code: string, message: string): never {
  throw new CanonicalApiException(409, code, message);
}

function view(row: Receipt) {
  return {
    id: row.id,
    import_id: row.import_id,
    concluded_at: row.concluded_at.toISOString(),
    recorded_count: row.recorded_count,
  };
}

@Injectable()
export class BatchConclusionService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  async inspect(actor: PeriodActor, periodId: string, batchId: string) {
    return inScopeSnapshot(this.db, async (tx) => {
      const permissions = await readActorPermissions(tx, this.rbac, actor);
      if (actor.role === 'PLATFORM_ADMIN' || !permissions.has(BILLING_PERMISSION)) forbidden();
      const batch = await this.scopedBatch(tx, actor, periodId, batchId);
      const importId = batch.source_import_id;
      if (!importId) return { state: 'NOT_PROMOTED', import_id: null };
      const key = { merchant_id: actor.merchantId, batch_id: batchId, import_id: importId };
      const rows = await this.sourceRows(tx, key, batch.carrier_account_id);
      await this.assertScope(tx, actor, permissions, rows);
      if (await this.receipt(tx, key)) return { state: 'CONCLUDED', import_id: importId };
      if (batch.period.status !== 'OPEN') return { state: 'PERIOD_CLOSED', import_id: importId };
      return { state: this.complete(rows) ? 'READY' : 'INCOMPLETE', import_id: importId };
    });
  }

  async conclude(actor: PeriodActor, periodId: string, batchId: string, importId: string) {
    return this.db.$transaction(
      async (tx) => {
        const { actorSnapshot, permSet } = await this.rbac.lockAndAuthorizeActor(tx, actor, [
          BILLING_PERMISSION,
        ]);
        await assertLiveSession(tx, actor);
        if (actorSnapshot.role === 'PLATFORM_ADMIN') forbidden();
        const live = {
          ...actor,
          ...actorSnapshot,
          merchantId: actor.merchantId,
          userId: actor.userId,
        };
        const first = await this.scopedBatch(tx, live, periodId, batchId);
        const merchant_id = live.merchantId;
        // Promotion and bank writes always take the reference lock before the period lock.
        await lockBatchReference(
          tx,
          merchant_id,
          first.carrier_account_id,
          first.external_batch_ref
        );
        const [period] = await tx.$queryRaw<{ status: string }[]>`
          SELECT status FROM audit_periods
          WHERE id = ${periodId}::uuid AND merchant_id = ${merchant_id}::uuid
            AND carrier_account_id = ${first.carrier_account_id}::uuid
          FOR SHARE`;
        if (!period) notFound();
        const batch = await this.scopedBatch(tx, live, periodId, batchId);
        const key = { merchant_id, batch_id: batchId, import_id: importId };

        // An exact historical receipt may be replayed, but never create one on a superseded import.
        const prior = await this.receipt(tx, key);
        if (prior) {
          await this.assertReceiptScope(tx, live, permSet, prior.evidence);
          return { created: false, data: view(prior) };
        }
        if (batch.source_import_id !== importId)
          conflict('STALE_REVISION', 'Bản đối soát đã thay đổi, hãy tải lại trước khi kết luận');
        if (period.status !== 'OPEN') conflict('PERIOD_CLOSED', 'Kỳ đối soát đã đóng');

        const rows = await this.sourceRows(tx, key, batch.carrier_account_id);
        await this.assertScope(tx, live, permSet, rows);
        if (!this.complete(rows))
          conflict('MATCH_SNAPSHOT_INCOMPLETE', 'Chưa có kết quả so khớp đầy đủ để kết luận');

        const qualified = rows.flatMap((r) =>
          r.match_status === 'MATCHED' &&
          r.match_rule === 'PRIMARY_EXACT' &&
          r.shipment_id &&
          r.tracking_code &&
          r.match_id &&
          r.line_status !== 'ERROR'
            ? [
                {
                  id: r.line_id,
                  line_number: r.row_number,
                  matched_shipment_id: r.shipment_id,
                  tracking_code: r.tracking_code,
                  match_id: r.match_id,
                  branch_id: r.branch_id,
                  warehouse_id: r.warehouse_id,
                },
              ]
            : []
        );
        const { candidates } = billableCandidates(
          qualified,
          qualified.map((r) => ({ id: r.matched_shipment_id, tracking_code: r.tracking_code }))
        );
        const lineNumbers = new Map(qualified.map((r) => [r.id, r.line_number]));
        const [clock] = await tx.$queryRaw<{ recorded_at: Date }[]>`
          SELECT clock_timestamp() AS recorded_at`;
        if (!clock) throw new Error('Missing settlement conclusion clock');
        const { count: recorded_count } = candidates.length
          ? await tx.billableEvent.createMany({
              data: candidates.map((c) => ({
                ...c,
                merchant_id,
                carrier_account_id: batch.carrier_account_id,
                statement_id: importId,
                source_type: 'PROMOTED_IMPORT_LINE',
                source_import_line_id: c.statement_row_id,
                source_line_number: lineNumbers.get(c.statement_row_id) ?? null,
                recorded_by: live.userId,
                recorded_at: clock.recorded_at,
              })),
              skipDuplicates: true,
            })
          : { count: 0 };

        const receipt = await tx.batchConclusion.create({
          data: {
            ...key,
            concluded_by: live.userId,
            concluded_at: clock.recorded_at,
            recorded_count,
            evidence: qualified.map((r) => ({
              import_line_id: r.id,
              match_id: r.match_id,
              row_number: r.line_number,
              shipment_id: r.matched_shipment_id,
              branch_id: r.branch_id,
              warehouse_id: r.warehouse_id,
            })),
          },
        });
        await tx.auditLog.create({
          data: {
            merchant_id,
            user_id: live.userId,
            actor: live.userId,
            action: 'settlement_batch.concluded',
            entity_type: 'settlement_batch',
            entity_id: batchId,
            new_value: { receipt_id: receipt.id, import_id: importId, recorded_count },
          },
        });
        return { created: true, data: view(receipt) };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, timeout: 20_000 }
    );
  }

  private async scopedBatch(tx: Tx, actor: PeriodActor, periodId: string, batchId: string) {
    const scope = await grantedAccounts(tx, actor);
    const batch = await tx.settlementBatch.findFirst({
      where: {
        id: batchId,
        merchant_id: actor.merchantId,
        period_id: periodId,
        period: { carrier_account: { is: scope } },
      },
      select: {
        carrier_account_id: true,
        external_batch_ref: true,
        source_import_id: true,
        period: { select: { status: true } },
      },
    });
    if (!batch) notFound();
    return batch;
  }

  private receipt(tx: Tx, key: Key) {
    return tx.batchConclusion.findUnique({ where: { merchant_id_batch_id_import_id: key } });
  }

  private complete(rows: SourceRow[]) {
    return (
      rows.length > 0 &&
      rows.every(
        (r) =>
          r.line_status !== 'ERROR' &&
          r.match_id !== null &&
          ((r.match_status === 'MATCHED' && r.shipment_id !== null) ||
            r.match_status === 'NO_MATCH' ||
            r.match_status === 'AMBIGUOUS')
      )
    );
  }

  private async assertScope(
    tx: Tx,
    actor: ActorContext,
    permissions: Set<string>,
    rows: Pick<SourceRow, 'shipment_id' | 'branch_id' | 'warehouse_id'>[]
  ) {
    if (!actor.merchantId) forbidden();
    const scopes = await orderScopes(tx, actor, permissions);
    if (scopes.branches.all && scopes.warehouses.all) return;
    const origins = await orderOrigins(
      tx,
      actor.merchantId,
      rows.filter((r) => r.shipment_id)
    );
    // A tenant-wide search grant is not a grant to conclude a charge.
    if (origins.some((o) => !orderInScope({ ...scopes, tenantWide: false }, o))) notFound();
  }

  private async assertReceiptScope(
    tx: Tx,
    actor: ActorContext,
    permissions: Set<string>,
    evidence: Prisma.JsonValue
  ) {
    if (!Array.isArray(evidence)) throw new Error('Invalid settlement conclusion evidence');
    const rows = evidence.map((r) => {
      if (
        !r ||
        typeof r !== 'object' ||
        Array.isArray(r) ||
        typeof r.shipment_id !== 'string' ||
        (r.branch_id !== null && typeof r.branch_id !== 'string') ||
        (r.warehouse_id !== null && typeof r.warehouse_id !== 'string')
      )
        throw new Error('Invalid settlement conclusion evidence');
      return { shipment_id: r.shipment_id, branch_id: r.branch_id, warehouse_id: r.warehouse_id };
    });
    await this.assertScope(tx, actor, permissions, rows);
  }

  private sourceRows(tx: Tx, key: Key, accountId: string) {
    return tx.$queryRaw<SourceRow[]>`
      SELECT r.id AS line_id, l.row_number, r.status AS line_status, m.id AS match_id,
             m.status AS match_status, m.rule AS match_rule,
             s.id AS shipment_id, s.tracking_code, s.branch_id, s.warehouse_id
      FROM settlement_lines l
      JOIN carrier_statement_imports i ON i.merchant_id = l.merchant_id AND i.id = l.import_id
        AND i.carrier_account_id = ${accountId}::uuid AND i.status = 'STAGED'
      JOIN carrier_statement_import_lines r
        ON r.merchant_id = l.merchant_id AND r.import_id = l.import_id
        AND r.row_number = l.row_number
      LEFT JOIN waybill_match_results m
        ON m.merchant_id = l.merchant_id AND m.import_id = l.import_id
        AND m.row_number = l.row_number
      LEFT JOIN shipments s ON s.merchant_id = l.merchant_id
        AND s.id = m.shipment_id AND s.carrier_account_id = i.carrier_account_id
      WHERE l.merchant_id = ${key.merchant_id}::uuid AND l.settlement_batch_id = ${key.batch_id}::uuid
        AND l.import_id = ${key.import_id}::uuid
      ORDER BY l.row_number, r.id`;
  }
}
