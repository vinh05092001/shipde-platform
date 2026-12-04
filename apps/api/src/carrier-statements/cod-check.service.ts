import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import { accountScope } from '../carrier-accounts/carrier-account-scope';
import {
  orderInScope,
  orderOrigin,
  orderScopes,
  type OrderOrigin,
  type OrderScopes,
} from '../orders/order-scope';
import { PrismaService } from '../prisma/prisma.service';
import { isDeadlockOrSerializationError, RbacService } from '../rbac/rbac.service';
import type { StatementActor } from './carrier-statements.service';
import {
  codCheckView,
  codResult,
  type ShipmentSnapshot,
  type StoredFinding,
} from './cod-check-rules';
import { UUID } from './statement-input';

/** D1: the RBAC matrix "Run/review audit" grant (Owner, Accountant, Finance). */
export const RUN_AUDIT_PERMISSION = 'reconciliation:run_review_audit';
const ATTEMPTS = 3;
const CHUNK = 1000;

type Tx = Prisma.TransactionClient;

const notFound = (): never => {
  throw new CanonicalApiException(404, 'RESOURCE_NOT_FOUND', 'Không tìm thấy bảng kê');
};
const outOfScope = (): never => {
  throw new CanonicalApiException(403, 'FORBIDDEN', 'Bảng kê có vận đơn ngoài phạm vi của bạn');
};

function chunks<T>(items: T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += CHUNK) out.push(items.slice(i, i + CHUNK));
  return out;
}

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
    const statement = await this.findStatement(tx, actor, importId);
    // D5: a BLOCKED import is not audit input (no invalid blocking row enters an audit snapshot).
    if (statement.status !== 'STAGED') {
      throw new CanonicalApiException(
        409,
        'IMPORT_NOT_STAGED',
        'Bảng kê chưa đủ điều kiện kiểm tra'
      );
    }
    const scopes = await orderScopes(tx, actorSnapshot, permSet);
    const where = { import_id: statement.id, merchant_id: merchantId };
    const stored = await tx.codFinding.findMany({ where, orderBy: { row_number: 'asc' } });
    if (stored.length) {
      const ids = [...new Set(stored.flatMap((f) => (f.shipment_id ? [f.shipment_id] : [])))];
      const current = await this.shipments(tx, merchantId, { id: ids });
      // A shipment removed since the check has no origin left to authorize: only tenant-wide reads.
      if (current.length !== ids.length && !scopes.tenantWide) outOfScope();
      await this.assertScope(tx, merchantId, scopes, current);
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
    const found = await this.shipments(tx, merchantId, {
      tracking_code: waybills,
      carrier_account_id: statement.carrier_account_id,
    });
    await this.assertScope(tx, merchantId, scopes, found);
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

  /** Foreign, missing, malformed and out-of-account-scope imports are the same 404 (D1). */
  private async findStatement(tx: Tx, actor: StatementActor, importId: string) {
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
      select: { id: true, carrier_account_id: true, status: true },
    });
    return statement ?? notFound();
  }

  private async shipments(
    tx: Tx,
    merchant_id: string,
    by: { id: string[] } | { tracking_code: string[]; carrier_account_id: string }
  ) {
    const keys = 'id' in by ? by.id : by.tracking_code;
    const found = [];
    for (const part of chunks(keys)) {
      const filter =
        'id' in by
          ? { id: { in: part } }
          : { tracking_code: { in: part }, carrier_account_id: by.carrier_account_id };
      found.push(
        ...(await tx.shipment.findMany({
          where: { merchant_id, ...filter },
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

  /** D1: every compared shipment must be readable under the order read rule, or nothing is shown. */
  private async assertScope(tx: Tx, merchant_id: string, scopes: OrderScopes, rows: OrderOrigin[]) {
    if (scopes.tenantWide) return;
    const origins = new Map(rows.map((r) => [JSON.stringify([r.branch_id, r.warehouse_id]), r]));
    for (const origin of origins.values()) {
      const resolved = await orderOrigin(tx, merchant_id, {
        branch_id: origin.branch_id,
        warehouse_id: origin.warehouse_id,
      });
      if (!orderInScope(scopes, resolved)) outOfScope();
    }
  }
}
