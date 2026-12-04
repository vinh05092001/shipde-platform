import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { CodResultPage } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { orderScopes } from '../orders/order-scope';
import { PrismaService } from '../prisma/prisma.service';
import type { StatementActor } from './carrier-statements.service';
import { reportedOutcome, resultItem } from './cod-check-rules';
import { assertStoredScope, findCodStatement, importNotStaged } from './cod-check-scope';
import { RUN_AUDIT_PERMISSION } from './cod-check.service';
import { codCheckNotRun, codFindingsBinding, codFindingsQuery } from './cod-findings-query';
import { readStatementActorPermissions } from './statement-read-actor';
import { decodeCursor, encodeCursor } from './statement-read-query';

const forbidden = (): never => {
  throw new CanonicalApiException(403, 'FORBIDDEN', 'Không có quyền xem kết quả kiểm tra COD');
};

/** FEAT-AUD-02 A2: page through every stored COD result of one checked statement import. */
@Injectable()
export class CodFindingsService {
  constructor(@Inject(PrismaService) private readonly db: PrismaService) {}

  /**
   * D10: one RepeatableRead snapshot with ordinary reads, nothing written. The session, user and
   * role are re-read with the shop bound, then the permission, the query string, the import under
   * the carrier account rule, its state, the A1 replay scope over every stored shipment, the page.
   */
  list(actor: StatementActor, importId: string, url: string): Promise<CodResultPage> {
    return this.db.$transaction(
      async (tx) => {
        const permissions = await readStatementActorPermissions(tx, actor);
        if (!permissions.has(RUN_AUDIT_PERMISSION)) forbidden();
        const query = codFindingsQuery(url);
        const { statement, role, customRoleId } = await findCodStatement(tx, actor, importId);
        if (statement.status !== 'STAGED') importNotStaged();
        const where = { import_id: statement.id, merchant_id: actor.merchantId };
        if (!(await tx.codFinding.findFirst({ where, select: { id: true } }))) codCheckNotRun();
        const reader = { ...actor, role, customRoleId };
        const scopes = await orderScopes(tx, reader, permissions);
        if (!scopes.tenantWide) {
          const stored = await tx.codFinding.findMany({
            where: { ...where, shipment_id: { not: null } },
            select: { shipment_id: true },
            distinct: ['shipment_id'],
          });
          const ids = stored.flatMap((s) => (s.shipment_id ? [s.shipment_id] : []));
          await assertStoredScope(tx, actor.merchantId, scopes, ids);
        }
        const binding = codFindingsBinding(actor.merchantId, statement.id, query.outcome);
        const after = decodeCursor(query.cursor, binding);
        const rows = await tx.codFinding.findMany({
          where: {
            ...where,
            ...(query.outcome !== null && { outcome: query.outcome }),
            ...(after !== null && { row_number: { gt: after } }),
          },
          orderBy: { row_number: 'asc' },
          take: query.limit + 1,
        });
        const page = rows.slice(0, query.limit);
        const last = page.at(-1);
        // D11: a filter keeps only rows reported under it (a broken compared row is UNVERIFIABLE).
        const shown = page.filter(
          (r) => query.outcome === null || reportedOutcome(r) === query.outcome
        );
        return {
          import_id: statement.id,
          carrier_account_id: statement.carrier_account_id,
          outcome: query.outcome,
          items: shown.map(resultItem),
          next_cursor:
            rows.length > query.limit && last ? encodeCursor(binding, last.row_number) : null,
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead }
    );
  }
}
