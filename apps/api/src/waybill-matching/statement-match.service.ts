import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import { accountScope } from '../carrier-accounts/carrier-account-scope';
import type { StatementActor } from '../carrier-statements/carrier-statements.service';
import { UUID } from '../carrier-statements/statement-input';
import { sweepMissingStatementsAfterCommit } from '../missing-statements/missing-statement-sweep';
import { orderInScope, orderOrigin, orderScopes, type OrderScopes } from '../orders/order-scope';
import { PrismaService } from '../prisma/prisma.service';
import { isDeadlockOrSerializationError, RbacService } from '../rbac/rbac.service';
import {
  NORMALIZED_TRACKING_SQL,
  decideLines,
  lineWaybill,
  statementMatchView,
  type LineCandidate,
} from './statement-match-rules';
import {
  decideStatementLines,
  lineSourceOrderId,
  secondaryLookupIds,
  type OrderCandidate,
} from './statement-source-order';
import { CANDIDATE_LIMIT, MATCH_PERMISSION } from './waybill-match.service';

const ATTEMPTS = 3;
const CHUNK = 1000;

type Tx = Prisma.TransactionClient;
type Origin = { branch_id: string | null; warehouse_id: string | null };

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

/**
 * FEAT-MAT-01 A2: the primary exact rule over every line of one staged carrier statement, then
 * FEAT-MAT-02 A2: the secondary source order id rule for the lines the waybill found nothing for.
 */
@Injectable()
export class StatementMatchService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  /** D10: one RepeatableRead transaction; an abort or a concurrent first run is retried (then 409). */
  async run(actor: StatementActor, importId: string, correlationId: string) {
    const result = await this.inMatchTx((tx) => this.match(tx, actor, importId, correlationId));
    if (result.created && result.data.counts.MATCHED > 0) {
      void sweepMissingStatementsAfterCommit(this.db, {
        merchant_id: actor.merchantId,
        carrier_account_id: result.data.carrier_account_id,
      });
    }
    return result;
  }

  private async inMatchTx<T>(work: (tx: Tx) => Promise<T>): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.db.$transaction(work, {
          isolationLevel: 'RepeatableRead',
          maxWait: 10_000,
          timeout: 120_000,
        });
      } catch (err) {
        if (err instanceof CanonicalApiException) throw err;
        const raced = err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002';
        if (!raced && !isDeadlockOrSerializationError(err)) throw err;
        if (attempt >= ATTEMPTS) {
          throw new CanonicalApiException(409, 'CONFLICT', 'Bảng kê đang được đối soát', true);
        }
      }
    }
  }

  private async match(tx: Tx, actor: StatementActor, importId: string, correlationId: string) {
    const { actorSnapshot, permSet } = await this.rbac.lockAndAuthorizeActor(tx, actor, [
      MATCH_PERMISSION,
    ]);
    const { merchantId, userId } = actor;
    const statement = await this.findStatement(tx, actor, importId);
    if (statement.status !== 'STAGED') {
      throw new CanonicalApiException(
        409,
        'IMPORT_NOT_STAGED',
        'Bảng kê chưa đủ điều kiện đối soát'
      );
    }
    const scopes = await orderScopes(tx, actorSnapshot, permSet);
    const where = { import_id: statement.id, merchant_id: merchantId };
    const stored = await tx.waybillMatchResult.findMany({ where, orderBy: { row_number: 'asc' } });
    if (stored.length) {
      // D11: a stored match is shown only while its shipment is still readable by the caller.
      const ids = [...new Set(stored.flatMap((r) => (r.shipment_id ? [r.shipment_id] : [])))];
      const current: Origin[] = [];
      for (const part of chunks(ids))
        current.push(
          ...(await tx.shipment.findMany({
            where: { merchant_id: merchantId, id: { in: part } },
            select: { branch_id: true, warehouse_id: true },
          }))
        );
      if (current.length !== ids.length && !scopes.tenantWide) outOfScope();
      await this.assertScope(tx, merchantId, scopes, current);
      return { created: false, data: statementMatchView(statement, stored) };
    }
    const staged = await tx.carrierStatementImportLine.findMany({
      where,
      orderBy: { row_number: 'asc' },
      select: { row_number: true, waybill: true, source_order_id: true },
    });
    if (!staged.length) {
      throw new CanonicalApiException(500, 'INTERNAL_ERROR', 'Bảng kê không có dòng', false);
    }
    const lines = staged.map((l) => ({
      row_number: l.row_number,
      waybill: lineWaybill(l.waybill),
    }));
    const candidates = await this.candidates(
      tx,
      merchantId,
      statement.carrier_account_id,
      lines.map((l) => l.waybill)
    );
    const primary = decideLines(lines, candidates);
    // FEAT-MAT-02 D7/D8: the secondary rule only for primary misses that carry a source order id.
    const ids = staged.map((l) => lineSourceOrderId(l.source_order_id));
    const lookup = secondaryLookupIds(primary, ids);
    const byOrder = lookup.length
      ? await this.orderCandidates(tx, merchantId, statement.carrier_account_id, lookup)
      : [];
    const results = await decideStatementLines(primary, ids, byOrder);
    const matched = new Set(results.flatMap((r) => (r.shipment_id ? [r.shipment_id] : [])));
    // D11 (FEAT-MAT-02 D10): every matched shipment, whichever rule matched it.
    await this.assertScope(
      tx,
      merchantId,
      scopes,
      [...candidates, ...byOrder].filter((c) => matched.has(c.id))
    );
    await tx.waybillMatchResult.createMany({
      data: results.map((r) => ({ ...where, ...r, created_by: userId })),
    });
    const saved = await tx.waybillMatchResult.findMany({ where, orderBy: { row_number: 'asc' } });
    const view = statementMatchView(statement, saved);
    // D13: structured, masked audit: counts only, no waybill or shipment.
    await tx.auditLog.create({
      data: {
        merchant_id: merchantId,
        user_id: userId,
        actor: userId,
        action: 'carrier_statement_import.waybills_matched',
        entity_type: 'carrier_statement_import',
        entity_id: statement.id,
        new_value: {
          line_count: view.line_count,
          counts: view.counts,
          secondary_matched: results.filter(
            (r) => r.rule === 'SECONDARY_EXACT' && r.status === 'MATCHED'
          ).length,
        },
        reason: UUID.test(correlationId) ? `correlation_id:${correlationId}` : null,
      },
    });
    return { created: true, data: view };
  }

  /** D8: foreign, missing, malformed and out-of-account-scope imports are the same 404. */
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

  /**
   * D12: shipments of the import's account whose indexed normalized code is one of the lines' codes,
   * at most CANDIDATE_LIMIT + 1 per code. The expression is the index's constant text, never a bound
   * parameter, so the planner can use the index; decideLines re-checks every row in code.
   */
  private async candidates(tx: Tx, merchantId: string, accountId: string, waybills: string[]) {
    const out: LineCandidate[] = [];
    for (const part of chunks([...new Set(waybills)])) {
      const rows = await tx.$queryRaw<LineCandidate[]>`
        SELECT id, tracking_code, branch_id, warehouse_id, normalized
        FROM (
          SELECT id::text, tracking_code, branch_id, warehouse_id,
                 ${Prisma.raw(NORMALIZED_TRACKING_SQL)} AS normalized,
                 row_number() OVER (PARTITION BY ${Prisma.raw(NORMALIZED_TRACKING_SQL)} ORDER BY id) AS pos
          FROM shipments
          WHERE merchant_id = ${merchantId}::uuid
            AND carrier_account_id = ${accountId}::uuid
            AND ${Prisma.raw(NORMALIZED_TRACKING_SQL)} = ANY(${part}::text[])
        ) ranked
        WHERE pos <= ${CANDIDATE_LIMIT + 1}
        ORDER BY normalized, id`;
      out.push(...rows);
    }
    return out;
  }

  /**
   * FEAT-MAT-02 D8: shipments of the import's account whose order code is one of the ids, at most
   * CANDIDATE_LIMIT + 1 per code; decideSourceOrderMatch re-checks each row byte-equal in code.
   */
  private async orderCandidates(tx: Tx, merchantId: string, accountId: string, ids: string[]) {
    const out: OrderCandidate[] = [];
    for (const part of chunks(ids)) {
      const rows = await tx.$queryRaw<OrderCandidate[]>`
        SELECT id, order_code, branch_id, warehouse_id
        FROM (
          SELECT id::text, order_code, branch_id, warehouse_id,
                 row_number() OVER (PARTITION BY order_code ORDER BY id) AS pos
          FROM shipments
          WHERE merchant_id = ${merchantId}::uuid
            AND carrier_account_id = ${accountId}::uuid
            AND order_code = ANY(${part}::text[])
        ) ranked
        WHERE pos <= ${CANDIDATE_LIMIT + 1}
        ORDER BY order_code, id`;
      out.push(...rows);
    }
    return out;
  }

  /** D11: every matched shipment must be readable under the order read rule, or nothing is stored. */
  private async assertScope(tx: Tx, merchant_id: string, scopes: OrderScopes, rows: Origin[]) {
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
