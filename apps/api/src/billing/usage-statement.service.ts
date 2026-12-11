import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { UsageStatement } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { readActorPermissions } from '../carrier-address-mapping/read-actor';
import { inScopeSnapshot, orderScopes } from '../orders/order-scope';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import { BILLING_PERMISSION } from './billing.service';
import {
  ledgerLine,
  type LedgerRow,
  USAGE_TIMEZONE,
  usageQuery,
  usageTotals,
} from './usage-ledger';
import { type AmountRow, amountTotals } from './usage-price';

type Tx = Prisma.TransactionClient;

function forbidden(message: string): never {
  throw new CanonicalApiException(403, 'FORBIDDEN', message);
}

/**
 * D1: read-only, so the session, user, role, permissions and grants are ordinary reads in the
 * RepeatableRead snapshot (no FOR UPDATE). The statement is the whole shop's bill: only the system
 * Owner, a tenant-wide reader or a user granted every branch and every warehouse may read it.
 */
async function authorize(tx: Tx, rbac: RbacService, actor: ActorContext) {
  const permissions = await readActorPermissions(tx, rbac, actor);
  const user = await tx.user.findFirst({
    where: { id: actor.userId, merchant_id: actor.merchantId },
    select: { role: true, custom_role_id: true },
  });
  if (!user || user.role === 'PLATFORM_ADMIN' || !permissions.has(BILLING_PERMISSION))
    forbidden('Bạn không có quyền xem bảng kê phí sử dụng');
  const live = { ...actor, role: user.role, customRoleId: user.custom_role_id ?? undefined };
  const scopes = await orderScopes(tx, live, permissions);
  if (!scopes.tenantWide && !(scopes.branches.all && scopes.warehouses.all))
    forbidden('Bảng kê phí sử dụng cần quyền trên toàn cửa hàng');
}

/**
 * D4: charges recorded in the period and adjustments made in it, one ledger with each line's units
 * and its charge's billed_at. Every branch is filtered by the session shop; an adjustment joins its
 * charge inside the same shop.
 */
function ledgerSql(merchant_id: string, from: string, to: string) {
  return Prisma.sql`
    SELECT 'CHARGE' AS kind, e.id, e.recorded_at AS occurred_at, e.id AS billable_event_id,
           e.waybill, e.carrier_account_id, e.shipment_id, e.statement_id, e.statement_row_id,
           e.source_type, e.source_import_line_id, e.source_line_number,
           e.recorded_at AS billed_at, NULL::varchar AS reason_code, 1 AS units
      FROM billable_events e
     WHERE e.merchant_id = ${merchant_id}::uuid
       AND e.recorded_at >= ${from}::timestamptz AND e.recorded_at < ${to}::timestamptz
    UNION ALL
    SELECT a.kind, a.id, a.created_at, e.id, e.waybill, e.carrier_account_id, e.shipment_id,
           e.statement_id, e.statement_row_id, e.source_type, e.source_import_line_id,
            e.source_line_number, e.recorded_at, a.reason_code,
           CASE a.kind WHEN 'WAIVER' THEN -1 WHEN 'REINSTATEMENT' THEN 1 END
      FROM billing_adjustments a
      JOIN billable_events e ON e.merchant_id = a.merchant_id AND e.id = a.billable_event_id
     WHERE a.merchant_id = ${merchant_id}::uuid
       AND a.created_at >= ${from}::timestamptz AND a.created_at < ${to}::timestamptz`;
}

/** D17/D20: the shop's version in effect at the ledger line's billed_at (latest at or before it). */
function priceAtSql(merchant_id: string) {
  return Prisma.sql`
    LEFT JOIN LATERAL (
      SELECT v.id, v.code, v.unit_price_vnd, v.effective_from
        FROM billing_price_versions v
       WHERE v.merchant_id = ${merchant_id}::uuid AND v.effective_from <= ledger.billed_at
       ORDER BY v.effective_from DESC
       LIMIT 1
    ) p ON true`;
}

/** FEAT-BIL-02 A1/A3: the shop's month, one explained and priced line per ledger entry. */
@Injectable()
export class UsageStatementService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  /** D1: authorization first, then the query is validated; totals and page share one snapshot. */
  async statement(actor: ActorContext & { merchantId: string }, query: Record<string, unknown>) {
    return inScopeSnapshot(this.db, async (tx: Tx) => {
      await authorize(tx, this.rbac, actor);
      return this.read(tx, actor.merchantId, usageQuery(query), query.evidence_source === '1');
    });
  }

  private async read(
    tx: Tx,
    merchant_id: string,
    q: ReturnType<typeof usageQuery>,
    includeSource: boolean
  ): Promise<{ data: UsageStatement; total: number; page: number; page_size: number }> {
    const inPeriod = { gte: q.from, lt: q.to };
    // Sequential: one interactive transaction runs one query at a time.
    const charges = await tx.billableEvent.count({ where: { merchant_id, recorded_at: inPeriod } });
    const adjusted = (kind: string) =>
      tx.billingAdjustment.count({ where: { merchant_id, kind, created_at: inPeriod } });
    const waivers = await adjusted('WAIVER');
    const reinstatements = await adjusted('REINSTATEMENT');
    const from = q.from.toISOString();
    const to = q.to.toISOString();
    const offset = (q.page - 1) * q.page_size;
    const ledger = ledgerSql(merchant_id, from, to);
    const priceAt = priceAtSql(merchant_id);
    const rows = await tx.$queryRaw<LedgerRow[]>`
      SELECT ledger.*, p.id AS price_version_id, p.code AS price_code, p.unit_price_vnd,
             p.effective_from AS price_effective_from
        FROM (${ledger}) ledger
        ${priceAt}
       ORDER BY ledger.occurred_at, ledger.id
       LIMIT ${q.page_size} OFFSET ${offset}`;
    // D18/D19: the amount of every line of the period, not only this page, in bigint VND.
    const amounts = await tx.$queryRaw<AmountRow[]>`
      SELECT COALESCE(SUM(ledger.units * p.unit_price_vnd), 0)::bigint AS amount_vnd,
             COUNT(*) FILTER (WHERE p.id IS NULL)::int AS unpriced_lines
        FROM (${ledger}) ledger
        ${priceAt}`;
    // The evidence row's line number, read through its statement of the same shop.
    const evidence = await tx.statementRow.findMany({
      where: {
        id: {
          in: [
            ...new Set(
              rows
                .filter((r) => r.source_type !== 'PROMOTED_IMPORT_LINE')
                .map((r) => r.statement_row_id)
            ),
          ],
        },
        statement: { merchant_id },
      },
      select: { id: true, line_number: true },
    });
    const lineNumbers = new Map(evidence.map((r) => [r.id, r.line_number]));
    return {
      data: {
        period: q.period,
        timezone: USAGE_TIMEZONE,
        period_start: q.from.toISOString(),
        period_end: q.to.toISOString(),
        totals: { ...usageTotals(charges, waivers, reinstatements), ...amountTotals(amounts[0]) },
        lines: rows.map((row) => ledgerLine(row, lineNumbers, includeSource)),
      },
      total: charges + waivers + reinstatements,
      page: q.page,
      page_size: q.page_size,
    };
  }
}
