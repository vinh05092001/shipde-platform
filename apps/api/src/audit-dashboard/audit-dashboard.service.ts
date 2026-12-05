import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type {
  AuditDashboard,
  AuditDashboardFindingDetail,
  AuditDashboardFindingsList,
} from '@shipde/contracts';
import { MAX_FINDINGS } from '../audit-findings/findings-view';
import { CanonicalApiException } from '../auth/auth.service';
import { readActor, shipmentScope } from '../cod-ledger/cod-scope';
import { isUuid } from '../orders/order-input';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { isDeadlockOrSerializationError, RbacService } from '../rbac/rbac.service';
import {
  auditDashboardFindingDetailItem,
  auditDashboardFindingItem,
  type DrillDownClaim,
  type DrillDownRow,
} from './audit-dashboard-drill-down-view';
import {
  type AuditDashboardFindingsQuery,
  type AuditDashboardSummaryQuery,
  utcMidnight,
} from './audit-dashboard-input';
import {
  ACCEPTED_CLAIM,
  dashboardView,
  DISCREPANCY_TYPES,
  IMPORT_LINE_STATUSES,
  VERIFIED_FINDING,
  type Counted,
  type DashboardReads,
  type MoneyRead,
} from './audit-dashboard-view';

/**
 * D2: RBAC matrix "Run/review audit" (Owner A, Ops manager V, Finance A). The action grant
 * (Owner, Accountant, Finance) or the view-only grant an Ops manager role is given reads the summary
 * and drill-down views.
 */
export const AUDIT_DASHBOARD_PERMISSIONS = [
  'reconciliation:run_review_audit',
  'reconciliation:view_audit',
] as const;

export const canReadAuditDashboard = (perms: ReadonlySet<string>): boolean =>
  AUDIT_DASHBOARD_PERMISSIONS.some((p) => perms.has(p));

type Tx = Prisma.TransactionClient;

const counted = <K extends string>(key: K, n: { _all: number }): Counted<K> => ({
  key,
  count: n._all,
});

const findingNotFound = () =>
  new CanonicalApiException(HttpStatus.NOT_FOUND, 'RESOURCE_NOT_FOUND', 'Không tìm thấy phát hiện');

const SHIPMENT_SELECT = {
  id: true,
  tracking_code: true,
  order_code: true,
  carrier_code: true,
  current_status: true,
  branch_id: true,
  warehouse_id: true,
  declared_weight_g: true,
  charged_weight_g: true,
  quoted_fee: true,
  charged_fee: true,
  cod_amount: true,
  cod_collected: true,
  delivered_at: true,
  created_at: true,
} as const;

const DISCREPANCY_SELECT = {
  id: true,
  type: true,
  status: true,
  amount: true,
  created_at: true,
  resolved_at: true,
  statement_row_id: true,
  shipment_id: true,
  shipment: { select: SHIPMENT_SELECT },
} as const;

const SIBLING_SELECT = {
  id: true,
  type: true,
  status: true,
  amount: true,
  created_at: true,
  resolved_at: true,
  statement_row_id: true,
} as const;

const STATEMENT_ROW_SELECT = {
  id: true,
  statement_id: true,
  line_number: true,
  tracking_code: true,
  fee_type: true,
  charged_weight_g: true,
  charged_fee: true,
  cod_collected: true,
  match_status: true,
  matched_shipment_id: true,
  statement: {
    select: {
      merchant_id: true,
      period_start: true,
      period_end: true,
      checksum: true,
      status: true,
      created_at: true,
    },
  },
} as const;

const CASE_SELECT = {
  id: true,
  merchant_id: true,
  discrepancy_id: true,
  status: true,
  suspected_vnd: true,
  verified_vnd: true,
  accepted_vnd: true,
  received_vnd: true,
  opened_by: true,
  opened_at: true,
} as const;

const CLAIM_SELECT = {
  id: true,
  merchant_id: true,
  shipment_id: true,
  discrepancy_id: true,
  status: true,
  claim_type: true,
  requested_amount: true,
  accepted_amount: true,
  recovered_amount: true,
  created_at: true,
} as const;

@Injectable()
export class AuditDashboardService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  /**
   * D3/D10: one RepeatableRead snapshot. The session, user and permission re-check and every count
   * and sum are read together, so a revocation or a write landing mid-request cannot mix two states
   * into one dashboard. Ordinary reads only, no FOR UPDATE locks (read-only endpoint).
   */
  async summary(
    actor: ActorContext,
    query: AuditDashboardSummaryQuery = {}
  ): Promise<AuditDashboard> {
    return this.snapshot(actor, (tx, merchant_id, scope) =>
      this.reads(tx, merchant_id, scope, query).then(dashboardView)
    );
  }

  /**
   * D11–D13: paginated drill-down list of D1–D7 findings in one RepeatableRead snapshot, with
   * merchant + branch/warehouse shipment scope on every read and tenant-verified lineage.
   */
  async listFindings(
    actor: ActorContext,
    query: AuditDashboardFindingsQuery
  ): Promise<AuditDashboardFindingsList> {
    return this.snapshot(actor, async (tx, merchant_id, scope) => {
      const shipmentFilter = this.shipmentFilter(merchant_id, scope, query.carrier_code);
      const where: Prisma.DiscrepancyWhereInput = {
        merchant_id,
        type: query.type ? query.type : { in: [...DISCREPANCY_TYPES] },
        ...(query.status ? { status: query.status } : {}),
        ...(query.period ? { created_at: { gte: query.period.start, lt: query.period.end } } : {}),
        shipment: { is: shipmentFilter },
      };
      const [total, records] = await Promise.all([
        tx.discrepancy.count({ where }),
        tx.discrepancy.findMany({
          where,
          orderBy: [{ created_at: 'desc' }, { id: 'asc' }],
          skip: (query.page - 1) * query.page_size,
          take: query.page_size,
          select: DISCREPANCY_SELECT,
        }),
      ]);
      const findingIds = records.map((r) => r.id);
      const rowIds = [
        ...new Set(records.flatMap((r) => (r.statement_row_id ? [r.statement_row_id] : []))),
      ];
      const [rowsById, casesByFinding, claimsByFinding] = await Promise.all([
        this.loadStatementRows(tx, merchant_id, rowIds),
        this.loadCases(tx, merchant_id, findingIds),
        this.loadClaims(tx, merchant_id, shipmentFilter, findingIds),
      ]);
      const items = records.map((r) =>
        auditDashboardFindingItem(merchant_id, {
          ...r,
          statement_row: (r.statement_row_id && rowsById.get(r.statement_row_id)) || null,
          finding_case: casesByFinding.get(r.id) ?? null,
          claims: claimsByFinding.get(r.id) ?? [],
        })
      );
      return {
        filters: {
          from: query.period?.from ?? null,
          to: query.period?.to ?? null,
          carrier_code: query.carrier_code ?? null,
          type: query.type ?? null,
          status: query.status ?? null,
        },
        page: query.page,
        page_size: query.page_size,
        total,
        has_more: (query.page - 1) * query.page_size + items.length < total,
        items,
      };
    });
  }

  /**
   * D12–D14: single-finding drill-down detail with lineage and sibling findings on the same
   * waybill. Unknown, foreign, out-of-scope, non-audit and malformed ids return the same 404.
   */
  async getFinding(actor: ActorContext, id: string): Promise<AuditDashboardFindingDetail> {
    return this.snapshot(actor, async (tx, merchant_id, scope) => {
      // Authorized first: malformed id never answers before session and permission re-check.
      if (!isUuid(id)) throw findingNotFound();
      const shipmentFilter = this.shipmentFilter(merchant_id, scope);
      const record = await tx.discrepancy.findFirst({
        where: {
          id: id.toLowerCase(),
          merchant_id,
          type: { in: [...DISCREPANCY_TYPES] },
          shipment: { is: shipmentFilter },
        },
        select: DISCREPANCY_SELECT,
      });
      if (!record) throw findingNotFound();
      const siblingWhere: Prisma.DiscrepancyWhereInput = {
        merchant_id,
        shipment_id: record.shipment_id,
        id: { not: record.id },
        type: { in: [...DISCREPANCY_TYPES] },
        shipment: { is: shipmentFilter },
      };
      const [siblingCount, siblings, casesByFinding, claimsByFinding] = await Promise.all([
        tx.discrepancy.count({ where: siblingWhere }),
        tx.discrepancy.findMany({
          where: siblingWhere,
          orderBy: [{ created_at: 'asc' }, { id: 'asc' }],
          take: MAX_FINDINGS,
          select: SIBLING_SELECT,
        }),
        this.loadCases(tx, merchant_id, [record.id]),
        this.loadClaims(tx, merchant_id, shipmentFilter, [record.id]),
      ]);
      const rowIds = [
        ...new Set(
          [record.statement_row_id, ...siblings.map((s) => s.statement_row_id)].filter(
            (v): v is string => Boolean(v)
          )
        ),
      ];
      const rowsById = await this.loadStatementRows(tx, merchant_id, rowIds);
      return auditDashboardFindingDetailItem(
        merchant_id,
        {
          ...record,
          statement_row: (record.statement_row_id && rowsById.get(record.statement_row_id)) || null,
          finding_case: casesByFinding.get(record.id) ?? null,
          claims: claimsByFinding.get(record.id) ?? [],
        },
        siblings.map(({ statement_row_id, ...s }) => ({
          ...s,
          statement_row: (statement_row_id && rowsById.get(statement_row_id)) || null,
        })),
        siblingCount
      );
    });
  }

  private async snapshot<T>(
    actor: ActorContext,
    fn: (tx: Tx, merchant_id: string, scope: Prisma.ShipmentWhereInput) => Promise<T>
  ): Promise<T> {
    try {
      return await this.db.$transaction(
        async (tx) => {
          const { actor: fresh, permSet } = await readActor(tx, this.rbac, actor);
          if (fresh.role === 'PLATFORM_ADMIN' || !canReadAuditDashboard(permSet)) {
            throw new CanonicalApiException(
              403,
              'FORBIDDEN',
              'Bạn không có quyền xem bảng kiểm toán'
            );
          }
          const scope = await shipmentScope(tx, fresh, permSet);
          return fn(tx, fresh.merchantId, scope);
        },
        { isolationLevel: 'RepeatableRead' }
      );
    } catch (err) {
      if (!(err instanceof CanonicalApiException) && isDeadlockOrSerializationError(err)) {
        throw new CanonicalApiException(503, 'SERVICE_UNAVAILABLE', 'Hệ thống đang bận', true);
      }
      throw err;
    }
  }

  private shipmentFilter(
    merchant_id: string,
    scope: Prisma.ShipmentWhereInput,
    carrier_code?: AuditDashboardSummaryQuery['carrier_code']
  ): Prisma.ShipmentWhereInput {
    return {
      AND: [{ merchant_id }, scope, ...(carrier_code ? [{ carrier_code }] : [])],
    };
  }

  private async loadStatementRows(
    tx: Tx,
    merchant_id: string,
    rowIds: string[]
  ): Promise<Map<string, DrillDownRow>> {
    if (rowIds.length === 0) return new Map();
    const rows = await tx.statementRow.findMany({
      where: { id: { in: rowIds }, statement: { is: { merchant_id } } },
      select: STATEMENT_ROW_SELECT,
    });
    return new Map(rows.map((r) => [r.id, r]));
  }

  private async loadCases(tx: Tx, merchant_id: string, findingIds: string[]) {
    if (findingIds.length === 0) return new Map();
    const rows = await tx.findingCase.findMany({
      where: { merchant_id, discrepancy_id: { in: findingIds } },
      select: CASE_SELECT,
    });
    return new Map(rows.map((c) => [c.discrepancy_id, c]));
  }

  private async loadClaims(
    tx: Tx,
    merchant_id: string,
    shipmentFilter: Prisma.ShipmentWhereInput,
    findingIds: string[]
  ): Promise<Map<string, DrillDownClaim[]>> {
    const out = new Map<string, DrillDownClaim[]>();
    if (findingIds.length === 0) return out;
    const rows = await tx.claim.findMany({
      where: {
        merchant_id,
        discrepancy_id: { in: findingIds },
        shipment: { is: shipmentFilter },
      },
      orderBy: [{ created_at: 'asc' }, { id: 'asc' }],
      select: CLAIM_SELECT,
    });
    for (const row of rows) {
      if (!row.discrepancy_id) continue;
      const list = out.get(row.discrepancy_id) ?? [];
      list.push(row);
      out.set(row.discrepancy_id, list);
    }
    return out;
  }

  private async reads(
    tx: Tx,
    merchant_id: string,
    scope: Prisma.ShipmentWhereInput,
    query: AuditDashboardSummaryQuery
  ): Promise<DashboardReads> {
    // shipmentScope returns an empty filter only for tenant-wide readers (Owner, search:tenant_wide).
    const tenantWide = Object.keys(scope).length === 0;
    const shipmentWhere = this.shipmentFilter(merchant_id, scope, query.carrier_code);
    const createdWindow = query.period
      ? { created_at: { gte: query.period.start, lt: query.period.end } }
      : {};
    // D4: findings and claims are visible exactly when their shipment is. The shipment FK is by id
    // only, so the linked shipment must itself belong to the session shop, for every reader.
    const byShipment = { shipment: { is: shipmentWhere } };
    const statuses = await tx.shipment.groupBy({
      by: ['current_status'],
      where: { AND: [shipmentWhere, createdWindow] },
      _count: { _all: true },
    });
    const auditTypes = { type: { in: [...DISCREPANCY_TYPES] } };
    const findings = await tx.discrepancy.groupBy({
      by: ['type', 'status'],
      where: { merchant_id, ...auditTypes, ...createdWindow, ...byShipment },
      _count: { _all: true },
    });
    const finding = async (status: Prisma.EnumDiscrepancyStatusEnumFilter): Promise<MoneyRead> => {
      // D6: only a positive amount is money at stake; zero or negative rows count as findings only.
      const a = await tx.discrepancy.aggregate({
        where: {
          merchant_id,
          ...auditTypes,
          status,
          amount: { gt: 0n },
          ...createdWindow,
          ...byShipment,
        },
        _count: { _all: true },
        _sum: { amount: true },
      });
      return { count: a._count._all, amount: a._sum.amount };
    };
    const accepted = await tx.claim.aggregate({
      where: {
        merchant_id,
        status: { in: [...ACCEPTED_CLAIM] },
        accepted_amount: { gt: 0n },
        ...createdWindow,
        ...byShipment,
      },
      _count: { _all: true },
      _sum: { accepted_amount: true },
    });
    const received = await tx.claim.aggregate({
      where: {
        merchant_id,
        recovered_amount: { gt: 0n },
        ...createdWindow,
        ...byShipment,
      },
      _count: { _all: true },
      _sum: { recovered_amount: true },
    });
    return {
      quality: tenantWide ? await this.quality(tx, merchant_id, query) : null,
      statuses: statuses.map((g) => counted(g.current_status, g._count)),
      findings: findings.map((g) => ({ type: g.type, status: g.status, count: g._count._all })),
      money: {
        suspected: await finding({ equals: 'OPEN' }),
        verified: await finding({ in: [...VERIFIED_FINDING] }),
        carrier_accepted: { count: accepted._count._all, amount: accepted._sum.accepted_amount },
        bank_received: { count: received._count._all, amount: received._sum.recovered_amount },
      },
    };
  }

  /**
   * D4/D10: statement rows and import lines belong to a carrier account, not to a branch or
   * warehouse, so only tenant-wide readers see their counts (a scoped reader would otherwise see
   * shop-wide volume). Statement rows filter through their statement's shop, carrier and period
   * overlap; import lines filter through their import's shop, carrier and created_at window so
   * ERROR lines (without reported_on) remain counted.
   */
  private async quality(
    tx: Tx,
    merchant_id: string,
    query: AuditDashboardSummaryQuery
  ): Promise<DashboardReads['quality']> {
    const carrierAccount = query.carrier_code
      ? { carrier_account: { is: { merchant_id, carrier_code: query.carrier_code } } }
      : {};
    const statementPeriod = query.period
      ? {
          period_start: { lte: utcMidnight(query.period.to) },
          period_end: { gte: utcMidnight(query.period.from) },
        }
      : {};
    const rows = await tx.statementRow.groupBy({
      by: ['match_status'],
      where: {
        statement: {
          is: {
            merchant_id,
            ...carrierAccount,
            ...statementPeriod,
          },
        },
      },
      _count: { _all: true },
    });
    const importWhere: Prisma.CarrierStatementImportWhereInput = {
      merchant_id,
      ...carrierAccount,
      ...(query.period ? { created_at: { gte: query.period.start, lt: query.period.end } } : {}),
    };
    const lines = await tx.carrierStatementImportLine.groupBy({
      by: ['status'],
      where: {
        merchant_id,
        status: { in: [...IMPORT_LINE_STATUSES] },
        ...(query.carrier_code || query.period ? { import: { is: importWhere } } : {}),
      },
      _count: { _all: true },
    });
    return {
      statementRows: rows.map((g) => counted(g.match_status, g._count)),
      importLines: lines.map((g) => counted(g.status, g._count)),
    };
  }
}
