import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import { readStatementActorPermissions } from '../carrier-statements/statement-read-actor';
import { decodeCursor, encodeCursor } from '../carrier-statements/statement-read-query';
import { PrismaService } from '../prisma/prisma.service';
import { UUID } from './bank-statement-input';
import { importListQuery, importReadQuery, lineListQuery } from './bank-statement-read-query';
import { checkedIssues, importSummary, LINE_SELECT, lineView } from './bank-statement-read-views';
import { IMPORT_PERMISSION, importView, type BankActor } from './bank-statements.service';

type Tx = Prisma.TransactionClient;

const notFound = (): never => {
  throw new CanonicalApiException(404, 'RESOURCE_NOT_FOUND', 'Không tìm thấy sao kê ngân hàng');
};

/**
 * FEAT-IMP-05 A2: read the shop's bank statement imports, one import, and its lines.
 * D13: each read is one REPEATABLE READ snapshot with ordinary reads: session validity and the
 * grant are re-read first with the shop bound in every actor query, then the query is validated,
 * then the rows, so a page never mixes two states of the shop.
 */
@Injectable()
export class BankStatementReadsService {
  constructor(@Inject(PrismaService) private readonly db: PrismaService) {}

  listImports(actor: BankActor, url: string) {
    return this.read(actor, async (tx) => {
      const query = importListQuery(url);
      const binding = ['bank-imports', actor.merchantId.toLowerCase()];
      const after = decodeCursor(query.cursor, binding);
      const rows = await tx.bankStatementImport.findMany({
        where: {
          merchant_id: actor.merchantId,
          ...(after !== null && { revision: { lt: after } }),
        },
        orderBy: { revision: 'desc' },
        take: query.limit + 1,
      });
      const page = rows.slice(0, query.limit);
      const last = page.at(-1);
      return {
        items: page.map(importSummary),
        next_cursor:
          rows.length > query.limit && last ? encodeCursor(binding, last.revision) : null,
      };
    });
  }

  /** D16: exactly as the upload answered it, after the stored facts are checked. */
  getImport(actor: BankActor, importId: string, url: string) {
    return this.read(actor, async (tx) => {
      importReadQuery(url);
      const row = await this.findImport(tx, actor, importId);
      importSummary(row);
      const data = await importView(tx, row);
      checkedIssues(data.issues);
      return data;
    });
  }

  listLines(actor: BankActor, importId: string, url: string) {
    return this.read(actor, async (tx) => {
      const query = lineListQuery(url);
      const row = await this.findImport(tx, actor, importId);
      const binding = [
        'bank-lines',
        actor.merchantId.toLowerCase(),
        row.id,
        query.status,
        query.direction,
        query.issueCode,
      ];
      const after = decodeCursor(query.cursor, binding);
      const lines = await tx.bankStatementImportLine.findMany({
        where: {
          import_id: row.id,
          merchant_id: actor.merchantId,
          ...(query.status !== null && { status: query.status }),
          ...(query.direction !== null && { direction: query.direction }),
          // JSONB containment: the line has at least one issue with this code.
          ...(query.issueCode !== null && {
            issues: { array_contains: [{ code: query.issueCode }] },
          }),
          ...(after !== null && { row_number: { gt: after } }),
        },
        orderBy: { row_number: 'asc' },
        take: query.limit + 1,
        select: LINE_SELECT,
      });
      const page = lines.slice(0, query.limit);
      const last = page.at(-1);
      return {
        import_id: row.id,
        items: page.map(lineView),
        next_cursor:
          lines.length > query.limit && last ? encodeCursor(binding, last.row_number) : null,
      };
    });
  }

  private read<T>(actor: BankActor, body: (tx: Tx) => Promise<T>) {
    return this.db.$transaction(
      async (tx) => {
        const permissions = await readStatementActorPermissions(tx, actor);
        if (!permissions.has(IMPORT_PERMISSION)) {
          throw new CanonicalApiException(403, 'FORBIDDEN', 'Không có quyền xem sao kê ngân hàng');
        }
        return body(tx);
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead }
    );
  }

  /** D17: malformed, unknown and other-shop ids are the same 404. */
  private async findImport(tx: Tx, actor: BankActor, importId: string) {
    if (!UUID.test(importId)) notFound();
    const row = await tx.bankStatementImport.findFirst({
      where: { id: importId.toLowerCase(), merchant_id: actor.merchantId },
    });
    return row ?? notFound();
  }
}
