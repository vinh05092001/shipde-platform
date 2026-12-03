import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { CodLedgerEntry } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import type { LedgerQuery } from './cod-ledger-input';
import { ledgerEntry, type StatementCod } from './cod-ledger-view';
import { readActor, shipmentScope } from './cod-scope';

/** RBAC matrix "Run/review audit": Owner A, Ops manager V, Finance A (D2). */
export const COD_LEDGER_PERMISSION = 'reconciliation:run_review_audit';

@Injectable()
export class CodLedgerService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  /**
   * One RepeatableRead snapshot: the permission and scope re-check, the page of shipments and their
   * statement amounts are read together, so a revocation or a statement landing mid-request cannot
   * mix two states into one ledger line. Ordinary reads only (D6).
   */
  async list(actor: ActorContext, query: LedgerQuery): Promise<CodLedgerEntry[]> {
    return this.db.$transaction(
      async (tx) => {
        const { actor: fresh, permSet } = await readActor(tx, this.rbac, actor);
        if (fresh.role === 'PLATFORM_ADMIN' || !permSet.has(COD_LEDGER_PERMISSION)) {
          throw new CanonicalApiException(403, 'FORBIDDEN', 'Bạn không có quyền xem sổ COD');
        }
        return this.page(tx, actor.merchantId, await shipmentScope(tx, fresh, permSet), query);
      },
      { isolationLevel: 'RepeatableRead' }
    );
  }

  private async page(
    tx: Prisma.TransactionClient,
    merchant_id: string,
    scope: Prisma.ShipmentWhereInput,
    query: LedgerQuery
  ): Promise<CodLedgerEntry[]> {
    // D3: only DELIVERED shipments that carry COD owe a collection to the shop.
    const shipments = await tx.shipment.findMany({
      where: {
        AND: [
          { merchant_id, current_status: 'DELIVERED', cod_amount: { gt: 0n } },
          query.carrier_code ? { carrier_code: query.carrier_code } : {},
          scope,
        ],
      },
      orderBy: [{ delivered_at: { sort: 'desc', nulls: 'last' } }, { id: 'asc' }],
      skip: (query.page - 1) * query.page_size,
      take: query.page_size,
      select: {
        id: true,
        tracking_code: true,
        order_code: true,
        carrier_code: true,
        cod_amount: true,
        delivered_at: true,
      },
    });
    if (shipments.length === 0) return [];
    // D4: exact matches only, on statements of this shop; grouped per (shipment, statement).
    const groups = await tx.statementRow.groupBy({
      by: ['matched_shipment_id', 'statement_id'],
      where: {
        matched_shipment_id: { in: shipments.map((s) => s.id) },
        match_status: 'MATCHED_EXACT',
        statement: { merchant_id },
      },
      _sum: { cod_collected: true },
    });
    const reports: StatementCod[] = groups.map((g) => ({
      shipment_id: g.matched_shipment_id as string,
      statement_id: g.statement_id,
      cod_vnd: g._sum.cod_collected ?? 0n,
    }));
    return shipments.map((s) => ledgerEntry(s, reports));
  }
}
