import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import { orderScopes } from '../orders/order-scope';
import { PrismaService } from '../prisma/prisma.service';
import { isDeadlockOrSerializationError, RbacService } from '../rbac/rbac.service';
import type { StatementActor } from './carrier-statements.service';
import {
  codCheckView,
  codResult,
  type ShipmentSnapshot,
  type StoredFinding,
} from './cod-check-rules';
import {
  assertShipmentScope,
  assertStoredScope,
  chunks,
  findCodStatement,
  importNotStaged,
} from './cod-check-scope';
import { UUID } from './statement-input';

/** D1: the RBAC matrix "Run/review audit" grant (Owner, Accountant, Finance). */
export const RUN_AUDIT_PERMISSION = 'reconciliation:run_review_audit';
const ATTEMPTS = 3;

type Tx = Prisma.TransactionClient;

/** FEAT-AUD-02 A1: compare each staged statement line's COD with the shipment's expected COD. */
@Injectable()
export class CodCheckService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  /** D6: one RepeatableRead snapshot; an abort or a concurrent first run is retried (then 409). */
  async run(actor: StatementActor, importId: string, correlationId: string) {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.db.$transaction((tx) => this.check(tx, actor, importId, correlationId), {
          isolationLevel: 'RepeatableRead',
          maxWait: 10_000,
          timeout: 120_000,
        });
      } catch (err) {
        if (err instanceof CanonicalApiException) throw err;
        const raced = err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002';
        if (!raced && !isDeadlockOrSerializationError(err)) throw err;
        if (attempt >= ATTEMPTS) {
          throw new CanonicalApiException(409, 'CONFLICT', 'Bảng kê đang được kiểm tra', true);
        }
      }
    }
  }

  private async check(tx: Tx, actor: StatementActor, importId: string, correlationId: string) {
    const { actorSnapshot, permSet } = await this.rbac.lockAndAuthorizeActor(tx, actor, [
      RUN_AUDIT_PERMISSION,
    ]);
    const { merchantId, userId } = actor;
    const { statement } = await findCodStatement(tx, actor, importId);
    // D5: a BLOCKED import is not audit input (no invalid blocking row enters an audit snapshot).
    if (statement.status !== 'STAGED') importNotStaged();
    const scopes = await orderScopes(tx, actorSnapshot, permSet);
    const where = { import_id: statement.id, merchant_id: merchantId };
    const stored = await tx.codFinding.findMany({ where, orderBy: { row_number: 'asc' } });
    if (stored.length) {
      const ids = stored.flatMap((f) => (f.shipment_id ? [f.shipment_id] : []));
      await assertStoredScope(tx, merchantId, scopes, ids);
      return { created: false, data: codCheckView(statement, stored) };
    }
    const lines = await tx.carrierStatementImportLine.findMany({
      where,
      orderBy: { row_number: 'asc' },
      select: { row_number: true, waybill: true, cod_vnd: true },
    });
    // A staged import has at least one line (IMP-04 CHECK): none means corrupt input, never stored.
    if (!lines.length) {
      throw new CanonicalApiException(500, 'INTERNAL_ERROR', 'Bảng kê không có dòng', false);
    }
    const waybills = [...new Set(lines.map((l) => l.waybill ?? ''))];
    const found = await this.shipments(tx, merchantId, waybills, statement.carrier_account_id);
    await assertShipmentScope(tx, merchantId, scopes, found);
    const byWaybill = new Map(found.map((s) => [s.tracking_code, s as ShipmentSnapshot]));
    const data = lines.map(({ row_number, waybill, cod_vnd }) => {
      // A STAGED import has no ERROR line, so every line carries its waybill and COD (IMP-04 D9).
      if (!waybill || cod_vnd === null) {
        throw new CanonicalApiException(500, 'INTERNAL_ERROR', 'Dòng bảng kê thiếu dữ liệu', false);
      }
      const result = codResult(cod_vnd, byWaybill.get(waybill));
      return {
        ...where,
        row_number,
        waybill,
        carrier_cod_vnd: cod_vnd,
        ...result,
        created_by: userId,
      };
    });
    await tx.codFinding.createMany({ data });
    const saved: StoredFinding[] = await tx.codFinding.findMany({
      where,
      orderBy: { row_number: 'asc' },
    });
    const view = codCheckView(statement, saved);
    // D7: structured, masked audit: counts only, no waybill, shipment or amount.
    await tx.auditLog.create({
      data: {
        merchant_id: merchantId,
        user_id: userId,
        actor: userId,
        action: 'carrier_statement_import.cod_checked',
        entity_type: 'carrier_statement_import',
        entity_id: statement.id,
        new_value: { line_count: view.line_count, counts: view.counts },
        reason: UUID.test(correlationId) ? `correlation_id:${correlationId}` : null,
      },
    });
    return { created: true, data: view };
  }

  private async shipments(
    tx: Tx,
    merchant_id: string,
    waybills: string[],
    carrier_account_id: string
  ) {
    const found = [];
    for (const part of chunks(waybills)) {
      found.push(
        ...(await tx.shipment.findMany({
          where: { merchant_id, tracking_code: { in: part }, carrier_account_id },
          select: {
            id: true,
            tracking_code: true,
            current_status: true,
            cod_amount: true,
            branch_id: true,
            warehouse_id: true,
          },
        }))
      );
    }
    return found;
  }
}
