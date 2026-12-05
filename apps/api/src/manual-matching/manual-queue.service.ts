import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { ManualMatchQueuePage } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { accountScope } from '../carrier-accounts/carrier-account-scope';
import { readStatementActorPermissions } from '../carrier-statements/statement-read-actor';
import { decodeCursor, encodeCursor } from '../carrier-statements/statement-read-query';
import { orderInScope, orderOrigins, orderScopes } from '../orders/order-scope';
import { PrismaService } from '../prisma/prisma.service';
import { MATCH_PERMISSION } from './manual-match-rules';
import type { MatchActor } from './manual-match.service';
import {
  importNotFound,
  importNotStaged,
  queueBinding,
  queueQuery,
  type QueueState,
} from './manual-queue-query';
import { linkedShipments, queueItem, type QueueRow } from './manual-queue-view';

type Tx = Prisma.TransactionClient;

const forbidden = (): never => {
  throw new CanonicalApiException(403, 'FORBIDDEN', 'Không có quyền xem hàng đợi khớp thủ công');
};

/**
 * D10: OPEN is a line without an automatic MATCHED result and without an active manual link;
 * LINKED is a line holding an active manual link, whatever its automatic result.
 */
export function statePredicate(state: QueueState): Prisma.Sql {
  return state === 'OPEN'
    ? Prisma.sql`m.id IS NULL AND (r.status IS NULL OR r.status <> 'MATCHED')`
    : Prisma.sql`m.id IS NOT NULL`;
}

/**
 * D12: the shipments among `ids` the caller may read under the merged order read rule (also the
 * FEAT-MAT-04 A2 status list, D10).
 */
export async function readableShipments(
  tx: Tx,
  reader: MatchActor,
  permissions: Set<string>,
  ids: string[]
): Promise<Set<string>> {
  if (!ids.length) return new Set();
  const shipments = await tx.shipment.findMany({
    where: { id: { in: ids }, merchant_id: reader.merchantId },
    select: { id: true, branch_id: true, warehouse_id: true },
  });
  const scopes = await orderScopes(tx, reader, permissions);
  const origins = await orderOrigins(tx, reader.merchantId, shipments);
  return new Set(shipments.filter((_, i) => orderInScope(scopes, origins[i])).map((s) => s.id));
}

/** FEAT-MAT-03 A2: the manual match queue of one staged carrier statement import. */
@Injectable()
export class ManualQueueService {
  constructor(@Inject(PrismaService) private readonly db: PrismaService) {}

  /**
   * D11: one RepeatableRead snapshot with ordinary reads. The session, user and role are re-read
   * with the shop bound, then the permission, the query string, the import under the carrier
   * account rule, and the page.
   */
  list(actor: MatchActor, importId: string, url: string): Promise<ManualMatchQueuePage> {
    return this.db.$transaction(
      async (tx) => {
        const permissions = await readStatementActorPermissions(tx, actor);
        if (!permissions.has(MATCH_PERMISSION)) forbidden();
        const query = queueQuery(url);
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
        if (statement.status !== 'STAGED') importNotStaged();
        const binding = queueBinding(actor.merchantId, statement.id, query.state);
        const after = decodeCursor(query.cursor, binding) ?? 0;
        const rows = await this.rows(
          tx,
          actor.merchantId,
          statement.id,
          query.state,
          after,
          query.limit
        );
        const page = rows.slice(0, query.limit);
        const reader = { ...actor, role, customRoleId: custom_role_id };
        const visible = await readableShipments(tx, reader, permissions, linkedShipments(page));
        const last = page.at(-1);
        return {
          import_id: statement.id,
          carrier_account_id: statement.carrier_account_id,
          state: query.state,
          items: page.map((row) => queueItem(row, visible)),
          next_cursor:
            rows.length > query.limit && last ? encodeCursor(binding, last.row_number) : null,
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead }
    );
  }

  /** D10: one page plus one row, every join bound to the shop of the line. */
  private rows(
    tx: Tx,
    merchantId: string,
    importId: string,
    state: QueueState,
    after: number,
    limit: number
  ) {
    return tx.$queryRaw<QueueRow[]>`
      SELECT l.id::text AS line_id, l.row_number, l.status, l.waybill, l.source_order_id,
             l.batch_ref, to_char(l.reported_on, 'YYYY-MM-DD') AS reported_on,
             r.status AS auto_status, r.reason AS auto_reason,
             m.id::text AS match_id, m.shipment_id::text AS shipment_id, m.link_reason,
             m.linked_by::text AS linked_by, m.linked_at
      FROM carrier_statement_import_lines l
      LEFT JOIN waybill_match_results r
        ON r.import_id = l.import_id AND r.row_number = l.row_number
       AND r.merchant_id = l.merchant_id
      LEFT JOIN carrier_statement_line_matches m
        ON m.line_id = l.id AND m.merchant_id = l.merchant_id AND m.status = 'LINKED'
      WHERE l.import_id = ${importId}::uuid AND l.merchant_id = ${merchantId}::uuid
        AND l.status IN ('VALID', 'WARNING') AND l.row_number > ${after}
        AND ${statePredicate(state)}
      ORDER BY l.row_number
      LIMIT ${limit + 1}`;
  }
}
