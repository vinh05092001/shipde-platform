import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { StatementWaybillProcessingStatusPage } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { accountScope } from '../carrier-accounts/carrier-account-scope';
import { readStatementActorPermissions } from '../carrier-statements/statement-read-actor';
import { decodeCursor, encodeCursor } from '../carrier-statements/statement-read-query';
import type { MatchActor } from '../manual-matching/manual-match.service';
import { importNotFound } from '../manual-matching/manual-queue-query';
import { readableShipments } from '../manual-matching/manual-queue.service';
import { PrismaService } from '../prisma/prisma.service';
import {
  matchNotRun,
  matchedShipments,
  statusBinding,
  statusItem,
  statusQuery,
  type ImportStatus,
  type StatusGroupRow,
  type StatementStatus,
} from './statement-status';
import { WAYBILL_NORMALIZATION_VERSION } from './waybill-match';
import { MATCH_PERMISSION } from './waybill-match.service';

const forbidden = (): never => {
  throw new CanonicalApiException(403, 'FORBIDDEN', 'Không có quyền xem trạng thái xử lý vận đơn');
};

/**
 * D8: a STAGED statement's waybills from its stored match results and active manual links. A line's
 * shipment is its active link, else its MATCHED automatic result; every join is bound to the shop.
 */
export function stagedGroups(
  merchantId: string,
  importId: string,
  after: number,
  limit: number,
  status: StatementStatus | null = null
) {
  const shipment = Prisma.sql`COALESCE(m.shipment_id,
    CASE WHEN r.status = 'MATCHED' THEN r.shipment_id END)`;
  const ambiguous = Prisma.sql`count(*) FILTER (WHERE m.id IS NULL AND r.status = 'AMBIGUOUS')`;
  const shipmentCount = Prisma.sql`count(DISTINCT ${shipment})`;
  // Use the D8 classification on complete groups before applying the page limit.
  const filter =
    status === null
      ? Prisma.empty
      : Prisma.sql`
    AND (CASE
      WHEN ${ambiguous} > 0 OR ${shipmentCount} > 1 THEN 'AMBIGUOUS'
      WHEN ${shipmentCount} = 1 THEN 'MATCHED'
      ELSE 'CARRIER_ONLY'
    END) = ${status}`;
  return Prisma.sql`
    SELECT r.waybill, min(r.row_number)::int AS first_row, count(*)::int AS line_count,
           ${ambiguous}::int AS ambiguous_lines,
           ${shipmentCount}::int AS shipment_count,
           min(${shipment}::text) AS shipment_id
    FROM waybill_match_results r
    JOIN carrier_statement_import_lines l
      ON l.import_id = r.import_id AND l.row_number = r.row_number AND l.merchant_id = r.merchant_id
    LEFT JOIN carrier_statement_line_matches m
      ON m.line_id = l.id AND m.merchant_id = l.merchant_id AND m.status = 'LINKED'
    WHERE r.import_id = ${importId}::uuid AND r.merchant_id = ${merchantId}::uuid
    GROUP BY r.waybill
    HAVING min(r.row_number) > ${after} ${filter}
    ORDER BY first_row
    LIMIT ${limit + 1}`;
}

/** D8: a BLOCKED statement's waybills; lines without a waybill are not listed. */
export function blockedGroups(merchantId: string, importId: string, after: number, limit: number) {
  return Prisma.sql`
    SELECT l.waybill, min(l.row_number)::int AS first_row, count(*)::int AS line_count,
           0 AS ambiguous_lines, 0 AS shipment_count, NULL::text AS shipment_id
    FROM carrier_statement_import_lines l
    WHERE l.import_id = ${importId}::uuid AND l.merchant_id = ${merchantId}::uuid
      AND l.waybill IS NOT NULL
    GROUP BY l.waybill
    HAVING min(l.row_number) > ${after}
    ORDER BY first_row
    LIMIT ${limit + 1}`;
}

/** FEAT-MAT-04 A2: one processing status per waybill of one carrier statement import. */
@Injectable()
export class StatementStatusService {
  constructor(@Inject(PrismaService) private readonly db: PrismaService) {}

  /**
   * D10: one RepeatableRead snapshot with ordinary reads: the actor re-read with the shop bound,
   * the permission, the query string, the import under the carrier account rule, then the page.
   */
  list(
    actor: MatchActor,
    importId: string,
    url: string
  ): Promise<StatementWaybillProcessingStatusPage> {
    return this.db.$transaction(
      async (tx) => {
        const permissions = await readStatementActorPermissions(tx, actor);
        if (!permissions.has(MATCH_PERMISSION)) forbidden();
        const query = statusQuery(url);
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
        if (!user || user.role === 'PLATFORM_ADMIN') return forbidden();
        const { role, custom_role_id, ...grants } = user;
        const owner = role === 'OWNER' && !custom_role_id;
        const statement = await tx.carrierStatementImport.findFirst({
          where: {
            id: importId,
            merchant_id: actor.merchantId,
            carrier_account: { is: accountScope({ owner, ...grants }) },
          },
          select: { id: true, status: true, carrier_account_id: true },
        });
        if (!statement) return importNotFound();
        const status = statement.status as ImportStatus;
        const binding = statusBinding(actor.merchantId, statement.id, query.status);
        const after = decodeCursor(query.cursor, binding) ?? 0;
        if (status === 'STAGED') {
          const any = await tx.waybillMatchResult.findFirst({
            where: { import_id: statement.id, merchant_id: actor.merchantId },
            select: { id: true },
          });
          if (!any) matchNotRun();
        }
        const matchesImport =
          query.status === null ||
          (status === 'BLOCKED'
            ? query.status === 'DATA_INCOMPLETE'
            : query.status !== 'DATA_INCOMPLETE');
        const rows = matchesImport
          ? await tx.$queryRaw<StatusGroupRow[]>(
              status === 'STAGED'
                ? stagedGroups(actor.merchantId, statement.id, after, query.limit, query.status)
                : blockedGroups(actor.merchantId, statement.id, after, query.limit)
            )
          : [];
        const page = rows.slice(0, query.limit);
        const reader = { ...actor, role, customRoleId: custom_role_id };
        const ids = matchedShipments(status, page);
        const visible = await readableShipments(tx, reader, permissions, ids);
        const last = page.at(-1);
        return {
          import_id: statement.id,
          carrier_account_id: statement.carrier_account_id,
          import_status: status,
          normalization_version: WAYBILL_NORMALIZATION_VERSION,
          items: page.map((row) => statusItem(status, row, visible)),
          next_cursor:
            rows.length > query.limit && last ? encodeCursor(binding, last.first_row) : null,
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead }
    );
  }
}
