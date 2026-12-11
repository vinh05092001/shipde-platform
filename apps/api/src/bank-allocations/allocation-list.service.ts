import { Inject, Injectable } from '@nestjs/common';
import { Prisma, type BankAllocation as AllocationRow } from '@prisma/client';
import type { BankAllocationLink, BankAllocationList } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { PrismaService } from '../prisma/prisma.service';
import type { AllocationListQuery } from './allocation-list-input';
import { safeVnd } from './allocation-rules';
import {
  accountInScope,
  batchNotFound,
  grantedAccounts,
  notFound,
  type AllocationActor,
  type Tx,
} from './allocation-scope';
import { BankAllocationsService } from './bank-allocations.service';

/** D11: at most this many links per answer, oldest first; `has_more` says more exist. */
export const LIST_LIMIT = 200;

interface LineRow {
  transaction_id: string | null;
  amount_vnd: bigint | null;
  direction: string | null;
  status: string;
  is_duplicate: boolean;
}

/** FEAT-BNK-03 A2: the allocations of one bank line or one carrier batch, with what remains. */
@Injectable()
export class AllocationListService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(BankAllocationsService) private readonly allocations: BankAllocationsService
  ) {}

  /** One snapshot: the totals and the items agree with each other (REPEATABLE READ, no lock). */
  list(actor: AllocationActor, query: AllocationListQuery): Promise<BankAllocationList> {
    return this.db.$transaction(
      (tx) =>
        query.side === 'line' ? this.byLine(tx, actor, query) : this.byBatch(tx, actor, query),
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead }
    );
  }

  /** Totals count every live link of the line; items show only links to accounts in scope. */
  private async byLine(
    tx: Tx,
    actor: AllocationActor,
    query: Extract<AllocationListQuery, { side: 'line' }>
  ): Promise<BankAllocationList> {
    const { merchantId } = actor;
    const [line] = await tx.$queryRaw<LineRow[]>`
      SELECT transaction_id, amount_vnd, direction, status, is_duplicate
      FROM bank_statement_import_lines
      WHERE id = ${query.bank_line_id}::uuid AND merchant_id = ${merchantId}::uuid`;
    if (!line) notFound('bank_line_id');
    if (line.status === 'ERROR' || line.is_duplicate || line.direction !== 'CREDIT') {
      const message = 'Chỉ phân bổ giao dịch nhận tiền hợp lệ, không trùng lặp';
      throw new CanonicalApiException(409, 'LINE_NOT_ELIGIBLE', message, false);
    }
    const where = { merchant_id: merchantId, bank_line_id: query.bank_line_id };
    const amount = safeVnd(line.amount_vnd);
    const allocated = await this.allocated(tx, where);
    const scope = await grantedAccounts(tx, actor);
    const rows = scope
      ? await tx.bankAllocation.findMany({
          where: { ...where, carrier_account: scope },
          orderBy: [{ created_at: 'asc' }, { id: 'asc' }],
          take: LIST_LIMIT + 1,
        })
      : [];
    return {
      ...page(rows),
      line: {
        bank_line_id: query.bank_line_id,
        transaction_id: line.transaction_id,
        amount_vnd: amount,
        allocated_vnd: allocated,
        remaining_vnd: amount - allocated,
      },
      batch: null,
    };
  }

  /** D4 scope and batch identity; D10 flag: a later revision lowered the net below the links. */
  private async byBatch(
    tx: Tx,
    actor: AllocationActor,
    query: Extract<AllocationListQuery, { side: 'batch' }>
  ): Promise<BankAllocationList> {
    if (!(await accountInScope(tx, actor, query.carrier_account_id))) batchNotFound();
    const batch = await this.allocations.findBatch(tx, actor.merchantId, query);
    const pending = batch?.pending_statement_import_id;
    if (!batch?.carrier_statement_import_id) {
      if (!pending) batchNotFound();
      // Nothing was staged at close; do not invent a settled net or remaining amount.
      return {
        items: [],
        has_more: false,
        line: null,
        batch: null,
        pending_statement_import_id: pending,
      };
    }
    const where = {
      merchant_id: actor.merchantId,
      carrier_account_id: query.carrier_account_id,
      batch_ref: query.batch_ref,
    };
    const net = safeVnd(batch.net_vnd, true);
    const allocated = await this.allocated(tx, where);
    const rows = await tx.bankAllocation.findMany({
      where,
      orderBy: [{ created_at: 'asc' }, { id: 'asc' }],
      take: LIST_LIMIT + 1,
    });
    return {
      ...page(rows),
      line: null,
      ...(pending && { pending_statement_import_id: pending }),
      batch: {
        carrier_account_id: query.carrier_account_id,
        batch_ref: query.batch_ref,
        carrier_statement_import_id: batch.carrier_statement_import_id,
        net_vnd: net,
        allocated_vnd: allocated,
        remaining_vnd: net - allocated,
        over_allocated: allocated > net,
      },
    };
  }

  private async allocated(tx: Tx, where: Prisma.BankAllocationWhereInput): Promise<number> {
    const sum = await tx.bankAllocation.aggregate({ where, _sum: { amount_vnd: true } });
    return safeVnd(sum._sum.amount_vnd ?? 0n);
  }
}

function page(rows: AllocationRow[]): { items: BankAllocationLink[]; has_more: boolean } {
  return { items: rows.slice(0, LIST_LIMIT).map(link), has_more: rows.length > LIST_LIMIT };
}

export function link(row: AllocationRow): BankAllocationLink {
  return {
    id: row.id,
    bank_line_id: row.bank_line_id,
    carrier_account_id: row.carrier_account_id,
    batch_ref: row.batch_ref,
    carrier_statement_import_id: row.carrier_statement_import_id,
    amount_vnd: safeVnd(row.amount_vnd),
    allocated_by: row.allocated_by,
    created_at: row.created_at.toISOString(),
  };
}
