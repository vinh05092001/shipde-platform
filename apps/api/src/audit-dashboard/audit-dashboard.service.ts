import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { AuditDashboard } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { readActor, shipmentScope } from '../cod-ledger/cod-scope';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import {
  ACCEPTED_CLAIM,
  dashboardView,
  IMPORT_LINE_STATUSES,
  VERIFIED_FINDING,
  type Counted,
  type DashboardReads,
  type MoneyRead,
} from './audit-dashboard-view';

/**
 * D2: RBAC matrix "Run/review audit" (Owner A, Ops manager V, Finance A). The action grant
 * (Owner, Accountant, Finance) or the view-only grant an Ops manager role is given reads the summary.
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

@Injectable()
export class AuditDashboardService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  /**
   * D3: one RepeatableRead snapshot. The session, user and permission re-check and every count and
   * sum are read together, so a revocation or a write landing mid-request cannot mix two states into
   * one dashboard. Ordinary reads only, no FOR UPDATE locks (read-only endpoint).
   */
  async summary(actor: ActorContext): Promise<AuditDashboard> {
    return this.db.$transaction(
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
        return dashboardView(await this.reads(tx, actor.merchantId, scope));
      },
      { isolationLevel: 'RepeatableRead' }
    );
  }

  private async reads(
    tx: Tx,
    merchant_id: string,
    scope: Prisma.ShipmentWhereInput
  ): Promise<DashboardReads> {
    // shipmentScope returns an empty filter only for tenant-wide readers (Owner, search:tenant_wide).
    const tenantWide = Object.keys(scope).length === 0;
    // D4: findings and claims are visible exactly when their shipment is. The shipment FK is by id
    // only, so the linked shipment must itself belong to the session shop, for every reader.
    const byShipment = { shipment: { is: { AND: [{ merchant_id }, scope] } } };
    const statuses = await tx.shipment.groupBy({
      by: ['current_status'],
      where: { AND: [{ merchant_id }, scope] },
      _count: { _all: true },
    });
    const findings = await tx.discrepancy.groupBy({
      by: ['type', 'status'],
      where: { merchant_id, ...byShipment },
      _count: { _all: true },
    });
    const finding = async (status: Prisma.EnumDiscrepancyStatusEnumFilter): Promise<MoneyRead> => {
      // D6: only a positive amount is money at stake; zero or negative rows count as findings only.
      const a = await tx.discrepancy.aggregate({
        where: { merchant_id, status, amount: { gt: 0n }, ...byShipment },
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
        ...byShipment,
      },
      _count: { _all: true },
      _sum: { accepted_amount: true },
    });
    const received = await tx.claim.aggregate({
      where: { merchant_id, recovered_amount: { gt: 0n }, ...byShipment },
      _count: { _all: true },
      _sum: { recovered_amount: true },
    });
    return {
      quality: tenantWide ? await this.quality(tx, merchant_id) : null,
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
   * D4: statement rows and import lines belong to a carrier account, not to a branch or warehouse,
   * so only tenant-wide readers see their counts (a scoped reader would otherwise see shop-wide
   * volume). Statement rows count through their statement's shop.
   */
  private async quality(tx: Tx, merchant_id: string): Promise<DashboardReads['quality']> {
    const rows = await tx.statementRow.groupBy({
      by: ['match_status'],
      where: { statement: { merchant_id } },
      _count: { _all: true },
    });
    const lines = await tx.carrierStatementImportLine.groupBy({
      by: ['status'],
      where: { merchant_id, status: { in: [...IMPORT_LINE_STATUSES] } },
      _count: { _all: true },
    });
    return {
      statementRows: rows.map((g) => counted(g.match_status, g._count)),
      importLines: lines.map((g) => counted(g.status, g._count)),
    };
  }
}
