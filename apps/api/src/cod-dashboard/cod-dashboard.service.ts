import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { CodDashboard } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { accountGrants, type Granted } from '../cod-ledger/cod-bank-grants';
import { type BatchHit, bankLeg, batchHits } from '../cod-ledger/cod-bank-leg';
import { COD_LEDGER_PERMISSION } from '../cod-ledger/cod-ledger.service';
import type { StatementCod } from '../cod-ledger/cod-ledger-view';
import { readActor, shipmentScope } from '../cod-ledger/cod-scope';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import type { DashboardQuery } from './cod-dashboard-input';
import { codDashboard, type DashboardShipment, type StatementMeta } from './cod-dashboard-view';

/** D7: shipments are read in id-ordered chunks so every `in` list stays far below bind limits. */
export const CHUNK = 5000;

@Injectable()
export class CodDashboardService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  /**
   * One RepeatableRead snapshot (D6): the session, permission and scope re-check, the window's
   * shipments, their exact statement amounts, their bank legs (D9, D10) and the statements are read
   * together with ordinary reads, so a revocation, a statement or an allocation landing mid-request
   * cannot mix two states.
   */
  async read(actor: ActorContext, query: DashboardQuery): Promise<CodDashboard> {
    return this.db.$transaction(
      async (tx) => {
        const { actor: fresh, permSet } = await readActor(tx, this.rbac, actor);
        if (fresh.role === 'PLATFORM_ADMIN' || !permSet.has(COD_LEDGER_PERMISSION)) {
          throw new CanonicalApiException(403, 'FORBIDDEN', 'Bạn không có quyền xem bảng COD');
        }
        const scope = await shipmentScope(tx, fresh, permSet);
        const granted = await accountGrants(tx, actor);
        const { shipments, reports } = await this.collect(
          tx,
          actor.merchantId,
          scope,
          query,
          granted
        );
        const statements = await this.statements(tx, actor.merchantId, reports);
        return codDashboard(query, shipments, reports, statements);
      },
      { isolationLevel: 'RepeatableRead', timeout: 20_000 }
    );
  }

  private async collect(
    tx: Prisma.TransactionClient,
    merchant_id: string,
    scope: Prisma.ShipmentWhereInput,
    query: DashboardQuery,
    granted: Granted
  ) {
    const shipments: DashboardShipment[] = [];
    const reports: StatementCod[] = [];
    let after: string | undefined;
    for (;;) {
      // D3: DELIVERED shipments carrying COD, delivered inside the window, in the caller's scope.
      const page = await tx.shipment.findMany({
        where: {
          AND: [
            { merchant_id, current_status: 'DELIVERED', cod_amount: { gt: 0n } },
            { delivered_at: { gte: query.start, lt: query.end } },
            query.carrier_code ? { carrier_code: query.carrier_code } : {},
            after ? { id: { gt: after } } : {},
            scope,
          ],
        },
        orderBy: { id: 'asc' },
        take: CHUNK,
        select: {
          id: true,
          tracking_code: true,
          carrier_code: true,
          carrier_account_id: true,
          cod_amount: true,
        },
      });
      if (page.length > 0) {
        // FEAT-COD-01 D4: exact matches only, on statements of this shop.
        const groups = await tx.statementRow.groupBy({
          by: ['matched_shipment_id', 'statement_id'],
          where: {
            matched_shipment_id: { in: page.map((s) => s.id) },
            match_status: 'MATCHED_EXACT',
            statement: { merchant_id },
          },
          _sum: { cod_collected: true },
        });
        for (const g of groups)
          reports.push({
            shipment_id: g.matched_shipment_id as string,
            statement_id: g.statement_id,
            cod_vnd: g._sum.cod_collected ?? 0n,
          });
        // D9, D10: the FEAT-COD-01 bank leg of each shipment, granted accounts only, this chunk.
        const inScope = await granted(page.map((s) => s.carrier_account_id));
        const own = page.filter((s) => inScope.has(s.carrier_account_id));
        const hits = new Map<string, BatchHit[]>();
        for (const h of await batchHits(tx, merchant_id, own))
          hits.set(h.shipment_id, [...(hits.get(h.shipment_id) ?? []), h]);
        for (const s of page) {
          const mine = hits.get(s.id) ?? [];
          const { leg, received } = bankLeg(s.id, inScope.has(s.carrier_account_id), mine);
          shipments.push({
            id: s.id,
            carrier_code: s.carrier_code,
            cod_amount: s.cod_amount,
            bank_status: leg.bank_status,
            received,
          });
        }
      }
      if (page.length < CHUNK) return { shipments, reports };
      after = page[page.length - 1].id;
    }
  }

  private async statements(
    tx: Prisma.TransactionClient,
    merchant_id: string,
    reports: StatementCod[]
  ): Promise<StatementMeta[]> {
    const ids = [...new Set(reports.map((r) => r.statement_id))];
    const out: StatementMeta[] = [];
    for (let i = 0; i < ids.length; i += CHUNK) {
      const rows = await tx.carrierStatement.findMany({
        where: { merchant_id, id: { in: ids.slice(i, i + CHUNK) } },
        select: {
          id: true,
          period_start: true,
          period_end: true,
          status: true,
          carrier_account: { select: { carrier_code: true } },
        },
      });
      for (const { carrier_account, ...r } of rows)
        out.push({ ...r, carrier_code: carrier_account.carrier_code });
    }
    return out;
  }
}
