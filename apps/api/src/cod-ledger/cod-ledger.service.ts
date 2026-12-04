import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { CodLedgerBankLeg, CodLedgerEntry, CodLedgerSummary } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { grantedAccounts } from '../bank-allocations/allocation-scope';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import type { LedgerQuery } from './cod-ledger-input';
import { bankLeg, batchHits, type BankShipment } from './cod-bank-leg';
import { ledgerSummary, type SummaryLine } from './cod-ledger-summary';
import { ledgerEntry, type LedgerShipment, type StatementCod } from './cod-ledger-view';
import { readActor, shipmentScope } from './cod-scope';

/** RBAC matrix "Run/review audit": Owner A, Ops manager V, Finance A (D2). */
export const COD_LEDGER_PERMISSION = 'reconciliation:run_review_audit';

/** One answer of listCodLedger: the page, each line's bank leg in the same order, the D19 summary. */
export type LedgerResult = {
  data: CodLedgerEntry[];
  bank_legs: CodLedgerBankLeg[];
  summary: CodLedgerSummary | null;
};

/** D19: summary lines are read in id-ordered chunks, as FEAT-DASH-04 D7 does, far below bind limits. */
export const SUMMARY_CHUNK = 5000;

type Tx = Prisma.TransactionClient;
type Shipment = LedgerShipment & BankShipment;
/** D16: whether a carrier account lies inside the caller's carrier account grants. */
type Granted = (accountIds: string[]) => Promise<Set<string>>;

const SELECT = {
  id: true,
  tracking_code: true,
  order_code: true,
  carrier_code: true,
  carrier_account_id: true,
  cod_amount: true,
  delivered_at: true,
} as const;

@Injectable()
export class CodLedgerService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  /**
   * One RepeatableRead snapshot: the permission and scope re-check, the page of shipments, their
   * statement amounts, their bank legs and the period summary are read together, so a revocation,
   * a statement or an allocation landing mid-request cannot mix two states. Ordinary reads (D6).
   */
  async list(actor: ActorContext, query: LedgerQuery): Promise<LedgerResult> {
    return this.db.$transaction(
      async (tx) => {
        const { actor: fresh, permSet } = await readActor(tx, this.rbac, actor);
        if (fresh.role === 'PLATFORM_ADMIN' || !permSet.has(COD_LEDGER_PERMISSION)) {
          throw new CanonicalApiException(403, 'FORBIDDEN', 'Bạn không có quyền xem sổ COD');
        }
        const where = this.where(actor.merchantId, query, await shipmentScope(tx, fresh, permSet));
        const granted = await this.granted(tx, actor);
        // D3: only DELIVERED shipments that carry COD owe a collection to the shop.
        const shipments = await tx.shipment.findMany({
          where,
          orderBy: [{ delivered_at: { sort: 'desc', nulls: 'last' } }, { id: 'asc' }],
          skip: (query.page - 1) * query.page_size,
          take: query.page_size,
          select: SELECT,
        });
        const { reports, legs } = await this.legs(tx, actor.merchantId, shipments, granted);
        return {
          data: shipments.map((s) => ledgerEntry(s, reports)),
          bank_legs: legs.map((l) => l.leg),
          summary: query.period
            ? await this.summary(tx, actor.merchantId, where, granted, query.period)
            : null,
        };
      },
      { isolationLevel: 'RepeatableRead', timeout: 20_000 }
    );
  }

  private where(
    merchant_id: string,
    query: LedgerQuery,
    scope: Prisma.ShipmentWhereInput
  ): Prisma.ShipmentWhereInput {
    return {
      AND: [
        { merchant_id, current_status: 'DELIVERED', cod_amount: { gt: 0n } },
        query.carrier_code ? { carrier_code: query.carrier_code } : {},
        // D18: the Vietnam-day window, half-open; a line without a delivery time is outside it.
        query.period ? { delivered_at: { gte: query.period.start, lt: query.period.end } } : {},
        scope,
      ],
    };
  }

  /** D16: the caller's carrier account grants (FEAT-BNK-03 D4), resolved per set of accounts. */
  private async granted(tx: Tx, actor: ActorContext): Promise<Granted> {
    const scope = await grantedAccounts(tx, {
      ...actor,
      merchantId: actor.merchantId,
      userId: actor.userId as string,
    });
    return async (accountIds) => {
      if (!scope || accountIds.length === 0) return new Set();
      const rows = await tx.carrierAccount.findMany({
        where: {
          AND: [{ merchant_id: actor.merchantId, id: { in: [...new Set(accountIds)] } }, scope],
        },
        select: { id: true },
      });
      return new Set(rows.map((r) => r.id));
    };
  }

  /** D4 statement amounts and D15-D17 bank legs of a set of shipments (at most one chunk). */
  private async legs(tx: Tx, merchant_id: string, shipments: BankShipment[], granted: Granted) {
    if (shipments.length === 0) return { reports: [] as StatementCod[], legs: [] };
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
    const inScope = await granted(shipments.map((s) => s.carrier_account_id));
    const hits = await batchHits(
      tx,
      merchant_id,
      shipments.filter((s) => inScope.has(s.carrier_account_id))
    );
    const legs = shipments.map((s) => bankLeg(s.id, inScope.has(s.carrier_account_id), hits));
    return { reports, legs };
  }

  /** D19: every line of the period in id-ordered chunks (FEAT-DASH-04 D7), same snapshot. */
  private async summary(
    tx: Tx,
    merchant_id: string,
    where: Prisma.ShipmentWhereInput,
    granted: Granted,
    period: { from: string; to: string }
  ): Promise<CodLedgerSummary> {
    const lines: SummaryLine[] = [];
    const reports: StatementCod[] = [];
    let after: string | undefined;
    for (;;) {
      const chunk: Shipment[] = await tx.shipment.findMany({
        where: { AND: [where, after ? { id: { gt: after } } : {}] },
        orderBy: { id: 'asc' },
        take: SUMMARY_CHUNK,
        select: SELECT,
      });
      const part = await this.legs(tx, merchant_id, chunk, granted);
      reports.push(...part.reports);
      chunk.forEach((s, i) =>
        lines.push({ id: s.id, cod_amount: s.cod_amount, received: part.legs[i].received })
      );
      if (chunk.length < SUMMARY_CHUNK) return ledgerSummary(period, lines, reports);
      after = chunk[chunk.length - 1].id;
    }
  }
}
