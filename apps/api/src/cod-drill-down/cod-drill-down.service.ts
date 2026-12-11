import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { CodDrillDown } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { promotedCodReports, promotedExactCodSource } from '../cod-ledger/cod-carrier-source';
import { COD_LEDGER_PERMISSION } from '../cod-ledger/cod-ledger.service';
import { ledgerEntry } from '../cod-ledger/cod-ledger-view';
import { readActor, shipmentScope } from '../cod-ledger/cod-scope';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import {
  COUNTED_MATCH_STATUS,
  drillRule,
  SOURCE_ROW_LIMIT,
  sourceRow,
  type SourceRecord,
} from './cod-drill-down-view';

const UUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

/** Unknown, foreign, out-of-scope and non-ledger shipments all answer the same 404 (D2). */
const notFound = () =>
  new CanonicalApiException(404, 'NOT_FOUND', 'Không tìm thấy dòng sổ COD', false);

@Injectable()
export class CodDrillDownService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  /**
   * D7: one RepeatableRead snapshot holds the re-authorization, the ledger line, the rule counts and
   * the source rows, so the summary always equals the sum of the counted rows shown. Ordinary reads
   * only, as FEAT-COD-01 D6.
   */
  async drill(actor: ActorContext, shipmentId: string): Promise<CodDrillDown> {
    return this.db.$transaction(
      async (tx) => {
        const { actor: fresh, permSet } = await readActor(tx, this.rbac, actor);
        if (fresh.role === 'PLATFORM_ADMIN' || !permSet.has(COD_LEDGER_PERMISSION)) {
          throw new CanonicalApiException(403, 'FORBIDDEN', 'Bạn không có quyền xem sổ COD');
        }
        // Authorized first: a malformed id never tells an unauthorized caller anything.
        if (!UUID.test(shipmentId)) throw notFound();
        const scope = await shipmentScope(tx, fresh, permSet);
        return this.read(tx, actor.merchantId, shipmentId.toLowerCase(), scope);
      },
      { isolationLevel: 'RepeatableRead' }
    );
  }

  private async read(
    tx: Prisma.TransactionClient,
    merchant_id: string,
    id: string,
    scope: Prisma.ShipmentWhereInput
  ): Promise<CodDrillDown> {
    // D2: exactly the lines listCodLedger shows (FEAT-COD-01 D3 and D7).
    const shipment = await tx.shipment.findFirst({
      where: {
        AND: [{ id, merchant_id, current_status: 'DELIVERED', cod_amount: { gt: 0n } }, scope],
      },
      select: {
        id: true,
        tracking_code: true,
        order_code: true,
        carrier_code: true,
        cod_amount: true,
        delivered_at: true,
      },
    });
    if (!shipment) throw notFound();
    const current = await promotedCodReports(tx, merchant_id, [id]);
    if (current.length) {
      const rows = await tx.$queryRaw<
        (Omit<SourceRecord, 'statement' | 'match_status' | 'cod_paid_at' | 'fee_type'> &
          SourceRecord['statement'])[]
      >`
        SELECT r.id, i.id AS statement_id, r.row_number AS line_number,
               l.waybill AS tracking_code, r.source_order_id AS order_code,
               l.cod_vnd AS cod_collected, i.carrier_account_id,
               p.period_start, p.period_end, i.file_sha256 AS checksum, i.status, i.created_at
        ${promotedExactCodSource(merchant_id, [id])}
        ORDER BY i.created_at, i.id, r.row_number
        LIMIT ${SOURCE_ROW_LIMIT + 1}`;
      const counted = current.reduce((sum, report) => sum + report.row_count, 0);
      return {
        summary: ledgerEntry(shipment, current),
        rule: drillRule([{ match_status: COUNTED_MATCH_STATUS, rows: counted }]),
        source_rows: rows
          .slice(0, SOURCE_ROW_LIMIT)
          .map(
            ({
              carrier_account_id,
              period_start,
              period_end,
              checksum,
              status,
              created_at,
              ...row
            }) =>
              sourceRow({
                ...row,
                match_status: COUNTED_MATCH_STATUS,
                fee_type: 'COD',
                cod_paid_at: null,
                statement: {
                  carrier_account_id,
                  period_start,
                  period_end,
                  checksum,
                  status,
                  created_at,
                },
              })
          ),
        source_rows_truncated: rows.length > SOURCE_ROW_LIMIT,
      };
    }
    // D3: rows linked to this shipment on this shop's statements only.
    const linked: Prisma.StatementRowWhereInput = {
      matched_shipment_id: id,
      statement: { merchant_id },
    };
    const groups = await tx.statementRow.groupBy({
      by: ['statement_id'],
      where: { ...linked, match_status: COUNTED_MATCH_STATUS },
      _sum: { cod_collected: true },
    });
    const counts = await tx.statementRow.groupBy({
      by: ['match_status'],
      where: linked,
      _count: { _all: true },
    });
    const rows = await tx.statementRow.findMany({
      where: linked,
      orderBy: [
        { statement: { created_at: 'asc' } },
        { statement_id: 'asc' },
        { line_number: 'asc' },
        { id: 'asc' },
      ],
      take: SOURCE_ROW_LIMIT + 1,
      select: {
        id: true,
        statement_id: true,
        line_number: true,
        tracking_code: true,
        order_code: true,
        fee_type: true,
        cod_collected: true,
        cod_paid_at: true,
        match_status: true,
        statement: {
          select: {
            carrier_account_id: true,
            period_start: true,
            period_end: true,
            checksum: true,
            status: true,
            created_at: true,
          },
        },
      },
    });
    const summary = ledgerEntry(
      shipment,
      groups.map((g) => ({
        shipment_id: id,
        statement_id: g.statement_id,
        cod_vnd: g._sum.cod_collected ?? 0n,
      }))
    );
    return {
      summary,
      rule: drillRule(counts.map((c) => ({ match_status: c.match_status, rows: c._count._all }))),
      source_rows: rows.slice(0, SOURCE_ROW_LIMIT).map(sourceRow),
      source_rows_truncated: rows.length > SOURCE_ROW_LIMIT,
    };
  }
}
