import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import { PrismaService } from '../prisma/prisma.service';
import { IMPORT_PERMISSION, type StatementActor } from './carrier-statements.service';
import { UUID } from './statement-input';
import { readStatementActorPermissions } from './statement-read-actor';
import { decodeCursor } from './statement-read-query';
import {
  containment,
  type IssueLineRow,
  issueBinding,
  issueListQuery,
  issuePage,
} from './statement-validation-issues';
import { notFound, validationScope } from './statement-validation.service';

/** FEAT-IMP-02 A2: page the issue lines of one carrier statement import's validation report. */
@Injectable()
export class StatementValidationIssuesService {
  constructor(@Inject(PrismaService) private readonly db: PrismaService) {}

  /**
   * D9: one REPEATABLE READ snapshot with ordinary reads (no locks on a read): session validity
   * and the grant (the shop bound in every actor query), then the query, the carrier account
   * scope, the import and the page, so a page never mixes two states of the shop.
   */
  list(actor: StatementActor, importId: string, url: string) {
    return this.db.$transaction(
      async (tx) => {
        const permissions = await readStatementActorPermissions(tx, actor);
        if (!permissions.has(IMPORT_PERMISSION)) {
          throw new CanonicalApiException(403, 'FORBIDDEN', 'Không có quyền xem lần nhập này');
        }
        const query = issueListQuery(url);
        // Malformed, unknown, foreign and out-of-scope ids are the same 404 (A1 D2).
        if (!UUID.test(importId)) throw notFound();
        const scope = await validationScope(tx, actor);
        const header = await tx.carrierStatementImport.findFirst({
          where: { id: importId, merchant_id: actor.merchantId, carrier_account: scope },
          select: { id: true },
        });
        if (!header) throw notFound();
        const binding = issueBinding(actor.merchantId, header.id, query);
        const after = decodeCursor(query.cursor, binding) ?? 0;
        const rows = await this.lines(tx, header.id, actor.merchantId, query, after);
        return { import_id: header.id, ...issuePage(rows, query, query.limit, binding) };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead }
    );
  }

  /**
   * D10: the lines after `after` that can hold a matching issue, in row order, `limit + 1` of them.
   * A line that is not VALID or carries issues is a candidate; it is selected when its issues
   * contain the filter, or when they are not a JSON array at all (SQL NULL on a non-VALID line
   * included), so a malformed line is always on the page and fails closed (D11), never filtered
   * away. `issues` is read as PostgreSQL text for the strict decoder (FEAT-IMP-04 D17).
   */
  private lines(
    tx: Prisma.TransactionClient,
    importId: string,
    merchantId: string,
    query: Parameters<typeof containment>[0] & { limit: number },
    after: number
  ) {
    return tx.$queryRaw<IssueLineRow[]>`
      SELECT l.row_number, l.status, l.issues::text AS issues
      FROM carrier_statement_import_lines l
      WHERE l.import_id = ${importId}::uuid AND l.merchant_id = ${merchantId}::uuid
        AND l.row_number > ${after}::int
        AND (l.status IS DISTINCT FROM 'VALID' OR l.issues IS NOT NULL)
        AND (jsonb_typeof(l.issues) IS DISTINCT FROM 'array'
          OR l.issues @> ${containment(query)}::jsonb)
      ORDER BY l.row_number
      LIMIT ${query.limit + 1}::int`;
  }
}
