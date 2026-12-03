import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import { accountScope } from '../carrier-accounts/carrier-account-scope';
import { readActorPermissions } from '../carrier-address-mapping/read-actor';
import { PrismaService } from '../prisma/prisma.service';
import { RbacService } from '../rbac/rbac.service';
import {
  IMPORT_PERMISSION,
  ISSUE_LINE_SELECT,
  ISSUE_LINES,
  toImport,
  type StatementActor,
} from './carrier-statements.service';
import { UUID } from './statement-input';
import {
  decodeCursor,
  encodeCursor,
  importListQuery,
  importReadQuery,
  invalidQuery,
  lineListQuery,
} from './statement-read-query';
import { withImportJson, withLineJson } from './statement-read-json';
import { importSummary, lineView } from './statement-read-views';

type Tx = Prisma.TransactionClient;
type AccountFilter = Prisma.CarrierAccountWhereInput;

const notFound = (): never => {
  throw new CanonicalApiException(404, 'RESOURCE_NOT_FOUND', 'Không tìm thấy lần nhập bảng kê');
};

/**
 * FEAT-IMP-04 A2: read statement imports per carrier account, one import, and its lines.
 * D18: each read is one REPEATABLE READ snapshot with ordinary reads (no FOR UPDATE on a read):
 * session validity and the grant are re-read first, then the query is validated, then the carrier
 * account scope and the rows, so a page never mixes two states of the shop.
 */
@Injectable()
export class StatementReadsService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  listImports(actor: StatementActor, url: string) {
    return this.read(actor, async (tx, scope) => {
      const query = importListQuery(url);
      // D19: an unknown, foreign or out-of-scope account is the same field error (A1 D2).
      const account = await tx.carrierAccount.findFirst({
        where: { AND: [{ id: query.accountId, merchant_id: actor.merchantId }, scope] },
        select: { id: true },
      });
      if (!account) invalidQuery('carrier_account_id', 'NOT_FOUND');
      const binding = ['imports', actor.merchantId.toLowerCase(), query.accountId];
      const after = decodeCursor(query.cursor, binding);
      const rows = await tx.carrierStatementImport.findMany({
        where: {
          merchant_id: actor.merchantId,
          carrier_account_id: query.accountId,
          ...(after !== null && { revision: { lt: after } }),
        },
        orderBy: { revision: 'desc' },
        take: query.limit + 1,
      });
      const page = rows.slice(0, query.limit);
      const last = page.at(-1);
      return {
        items: (await withImportJson(tx, actor.merchantId, page)).map(importSummary),
        next_cursor:
          rows.length > query.limit && last ? encodeCursor(binding, last.revision) : null,
      };
    });
  }

  getImport(actor: StatementActor, importId: string, url: string) {
    return this.read(actor, async (tx, scope) => {
      importReadQuery(url);
      const row = await this.findImport(tx, actor, importId, scope);
      const issueLines = await tx.carrierStatementImportLine.findMany({
        where: { import_id: row.id, merchant_id: actor.merchantId, status: { not: 'VALID' } },
        orderBy: { row_number: 'asc' },
        take: ISSUE_LINES,
        select: ISSUE_LINE_SELECT,
      });
      const [stored] = await withImportJson(tx, actor.merchantId, [row]);
      return toImport(stored, await withLineJson(tx, actor.merchantId, row.id, issueLines));
    });
  }

  listLines(actor: StatementActor, importId: string, url: string) {
    return this.read(actor, async (tx, scope) => {
      const query = lineListQuery(url);
      const row = await this.findImport(tx, actor, importId, scope);
      const binding = [
        'lines',
        actor.merchantId.toLowerCase(),
        row.id,
        query.status,
        query.batchRef,
        query.issueCode,
      ];
      const after = decodeCursor(query.cursor, binding);
      const lines = await tx.carrierStatementImportLine.findMany({
        where: {
          import_id: row.id,
          merchant_id: actor.merchantId,
          ...(query.status !== null && { status: query.status }),
          ...(query.batchRef !== null && { batch_ref: query.batchRef }),
          // JSONB containment: the line has at least one issue with this code.
          ...(query.issueCode !== null && {
            issues: { array_contains: [{ code: query.issueCode }] },
          }),
          ...(after !== null && { row_number: { gt: after } }),
        },
        orderBy: { row_number: 'asc' },
        take: query.limit + 1,
      });
      const page = lines.slice(0, query.limit);
      const last = page.at(-1);
      return {
        import_id: row.id,
        items: (await withLineJson(tx, actor.merchantId, row.id, page)).map(lineView),
        next_cursor:
          lines.length > query.limit && last ? encodeCursor(binding, last.row_number) : null,
      };
    });
  }

  private read<T>(actor: StatementActor, body: (tx: Tx, scope: AccountFilter) => Promise<T>) {
    return this.db.$transaction(
      async (tx) => {
        const permissions = await readActorPermissions(tx, this.rbac, actor);
        if (!permissions.has(IMPORT_PERMISSION)) {
          throw new CanonicalApiException(403, 'FORBIDDEN', 'Không có quyền xem bảng kê');
        }
        return body(tx, await this.scope(tx, actor));
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead }
    );
  }

  /** The A1 carrier account scope; a platform admin or a missing member is forbidden. */
  private async scope(tx: Tx, actor: StatementActor): Promise<AccountFilter> {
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
    if (!user || user.role === 'PLATFORM_ADMIN') {
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Không có quyền xem bảng kê');
    }
    const { role, custom_role_id, ...grants } = user;
    return accountScope({ owner: role === 'OWNER' && !custom_role_id, ...grants });
  }

  /** Malformed, unknown, foreign and out-of-account-scope ids are the same 404 (D19). */
  private async findImport(tx: Tx, actor: StatementActor, importId: string, scope: AccountFilter) {
    if (!UUID.test(importId)) notFound();
    const row = await tx.carrierStatementImport.findFirst({
      where: {
        id: importId.toLowerCase(),
        merchant_id: actor.merchantId,
        carrier_account: { is: scope },
      },
    });
    return row ?? notFound();
  }
}
