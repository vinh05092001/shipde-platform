import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { BankReferenceMatchLink, BankReferenceMatchList } from '@shipde/contracts';
import {
  accountInScope,
  batchNotFound,
  grantedAccounts,
  type AllocationActor,
  type Tx,
} from '../bank-allocations/allocation-scope';
import { UUID } from '../bank-statements/bank-statement-input';
import { PrismaService } from '../prisma/prisma.service';
import { matchNotFound, type MatchListQuery } from './match-list-input';

/** D12: at most this many links per answer; `has_more` says more exist. */
export const MATCH_LIST_LIMIT = 200;

const LINK_SELECT = {
  id: true,
  bank_line_id: true,
  transaction_id: true,
  carrier_account_id: true,
  carrier_statement_import_id: true,
  batch_ref: true,
  match_kind: true,
  matched_by: true,
  created_at: true,
  bank_line: { select: { import_id: true, row_number: true } },
} satisfies Prisma.BankReferenceMatchSelect;

type LinkRow = Prisma.BankReferenceMatchGetPayload<{ select: typeof LINK_SELECT }>;

/** FEAT-BNK-01 A2: the exact-reference links of one bank import or one carrier batch. */
@Injectable()
export class MatchListService {
  constructor(@Inject(PrismaService) private readonly db: PrismaService) {}

  /** D12: one REPEATABLE READ snapshot, no lock; only links whose account is inside the grants. */
  list(actor: AllocationActor, query: MatchListQuery): Promise<BankReferenceMatchList> {
    return this.db.$transaction(
      (tx) =>
        query.side === 'import' ? this.byImport(tx, actor, query) : this.byBatch(tx, actor, query),
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead }
    );
  }

  /** Any status of the shop's own import; an unknown, malformed or foreign id is one 404. */
  private async byImport(
    tx: Tx,
    actor: AllocationActor,
    query: Extract<MatchListQuery, { side: 'import' }>
  ): Promise<BankReferenceMatchList> {
    if (!UUID.test(query.import_id)) matchNotFound('import_id');
    const importId = query.import_id.toLowerCase();
    const found = await tx.bankStatementImport.findFirst({
      where: { id: importId, merchant_id: actor.merchantId },
      select: { id: true },
    });
    if (!found) matchNotFound('import_id');
    const scope = await grantedAccounts(tx, actor);
    const rows = scope
      ? await tx.bankReferenceMatch.findMany({
          where: {
            merchant_id: actor.merchantId,
            bank_line: { import_id: importId },
            carrier_account: scope,
          },
          orderBy: [{ bank_line: { row_number: 'asc' } }, { id: 'asc' }],
          take: MATCH_LIST_LIMIT + 1,
          select: LINK_SELECT,
        })
      : [];
    return page(rows);
  }

  /** D4/D6: an unknown, foreign or out-of-scope account is one identical 404. */
  private async byBatch(
    tx: Tx,
    actor: AllocationActor,
    query: Extract<MatchListQuery, { side: 'batch' }>
  ): Promise<BankReferenceMatchList> {
    if (!(await accountInScope(tx, actor, query.carrier_account_id))) batchNotFound();
    const rows = await tx.bankReferenceMatch.findMany({
      where: {
        merchant_id: actor.merchantId,
        carrier_account_id: query.carrier_account_id,
        batch_ref: query.batch_ref,
      },
      orderBy: [{ created_at: 'asc' }, { id: 'asc' }],
      take: MATCH_LIST_LIMIT + 1,
      select: LINK_SELECT,
    });
    return page(rows);
  }
}

function page(rows: LinkRow[]): BankReferenceMatchList {
  return {
    items: rows.slice(0, MATCH_LIST_LIMIT).map(view),
    has_more: rows.length > MATCH_LIST_LIMIT,
  };
}

/** No amount: a link is not an allocation (D9). */
function view(row: LinkRow): BankReferenceMatchLink {
  return {
    id: row.id,
    bank_line_id: row.bank_line_id,
    import_id: row.bank_line.import_id,
    row_number: row.bank_line.row_number,
    transaction_id: row.transaction_id,
    carrier_account_id: row.carrier_account_id,
    carrier_statement_import_id: row.carrier_statement_import_id,
    batch_ref: row.batch_ref,
    // FEAT-BNK-02 D14: the stored kind, EXACT_REFERENCE or a confirmed suggestion's SUGGESTED.
    match_kind: row.match_kind as BankReferenceMatchLink['match_kind'],
    matched_by: row.matched_by,
    created_at: row.created_at.toISOString(),
  };
}
