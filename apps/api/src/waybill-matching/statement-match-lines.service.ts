import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { StatementWaybillMatchLinePage } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { accountScope } from '../carrier-accounts/carrier-account-scope';
import type { StatementActor } from '../carrier-statements/carrier-statements.service';
import { readStatementActorPermissions } from '../carrier-statements/statement-read-actor';
import { decodeCursor, encodeCursor } from '../carrier-statements/statement-read-query';
import { orderInScope, orderOrigins, orderScopes } from '../orders/order-scope';
import { PrismaService } from '../prisma/prisma.service';
import {
  lineItem,
  linesBinding,
  linesNotFound,
  linesNotStaged,
  linesQuery,
  pageShipments,
  type StoredLine,
} from './statement-match-lines';
import { MATCH_PERMISSION } from './waybill-match.service';

type Tx = Prisma.TransactionClient;

const forbidden = (): never => {
  throw new CanonicalApiException(403, 'FORBIDDEN', 'Không có quyền xem kết quả khớp vận đơn');
};

/** FEAT-MAT-01 C1: the stored per-line waybill match results of one staged statement. */
@Injectable()
export class StatementMatchLinesService {
  constructor(@Inject(PrismaService) private readonly db: PrismaService) {}

  /**
   * D21: one RepeatableRead snapshot with ordinary reads: the session, user and role re-read with
   * the shop bound, the permission, the query string, the import under the carrier account rule,
   * then the page. Nothing is decided or written.
   */
  list(
    actor: StatementActor,
    importId: string,
    url: string
  ): Promise<StatementWaybillMatchLinePage> {
    return this.db.$transaction(
      async (tx) => {
        const permissions = await readStatementActorPermissions(tx, actor);
        if (!permissions.has(MATCH_PERMISSION)) forbidden();
        const query = linesQuery(url);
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
        if (!statement) return linesNotFound();
        if (statement.status !== 'STAGED') linesNotStaged();
        const binding = linesBinding(actor.merchantId, statement.id);
        const after = decodeCursor(query.cursor, binding) ?? 0;
        const rows = await tx.$queryRaw<StoredLine[]>`
          SELECT row_number, waybill, rule, status, reason, shipment_id::text AS shipment_id
          FROM waybill_match_results
          WHERE import_id = ${statement.id}::uuid AND merchant_id = ${actor.merchantId}::uuid
            AND row_number > ${after}
          ORDER BY row_number
          LIMIT ${query.limit + 1}`;
        const page = rows.slice(0, query.limit);
        const reader = { ...actor, role, customRoleId: custom_role_id };
        const visible = await this.visible(tx, reader, permissions, pageShipments(page));
        const last = page.at(-1);
        return {
          import_id: statement.id,
          carrier_account_id: statement.carrier_account_id,
          items: page.map((row) => lineItem(row, visible)),
          next_cursor:
            rows.length > query.limit && last ? encodeCursor(binding, last.row_number) : null,
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead }
    );
  }

  /** D21: the matched shipments of a page the caller may read under the merged order read rule. */
  private async visible(
    tx: Tx,
    reader: StatementActor,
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
}
