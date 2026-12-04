import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { BankMatchSuggestionList } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { UUID } from '../bank-statements/bank-statement-input';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import { readSuggestionActor } from './suggestion-actor';
import { MAX_CANDIDATES, suggestBatches, type BatchFacts } from './suggestion-rules';

/** D8: the RBAC matrix "Allocate bank receipt" grant: the person who will confirm a suggestion. */
export const ALLOCATE_PERMISSION = 'reconciliation:allocate_bank_receipt';
/** D9: the response lists the first suggested lines in row order; the counts cover every line. */
export const SUGGESTED_LINES = 100;

export type SuggestionActor = ActorContext & { merchantId: string; userId: string };
type Tx = Prisma.TransactionClient;
type BatchRow = Omit<BatchFacts, 'net_vnd'> & { net_vnd: bigint };

function notFound(): never {
  throw new CanonicalApiException(404, 'RESOURCE_NOT_FOUND', 'Không tìm thấy sao kê ngân hàng');
}

/** Integer VND read from BIGINT: a value outside 0..MAX_SAFE_INTEGER fails closed (500). */
export function safeVnd(value: bigint | number): number {
  const n = typeof value === 'bigint' ? Number(value) : value;
  if (!Number.isSafeInteger(n) || n < 0 || BigInt(n) !== BigInt(value)) {
    throw new CanonicalApiException(500, 'INTERNAL_ERROR', 'Số tiền vượt giới hạn xử lý', false);
  }
  return n;
}

/** FEAT-BNK-02 A1: suggested carrier batches for the inbound transactions of one bank import. */
@Injectable()
export class BankMatchSuggestionsService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  async list(actor: SuggestionActor, importId: string): Promise<BankMatchSuggestionList> {
    try {
      // D8: one snapshot, so the grants, the bank lines and the batches agree with each other.
      return await this.db.$transaction((tx) => this.read(tx, actor, importId), {
        isolationLevel: 'RepeatableRead',
        maxWait: 10_000,
        timeout: 60_000,
      });
    } catch (err) {
      if (err instanceof CanonicalApiException) throw err;
      throw new CanonicalApiException(
        503,
        'SERVICE_UNAVAILABLE',
        'Chưa tải được gợi ý khớp, hãy thử lại',
        true
      );
    }
  }

  private async read(tx: Tx, actor: SuggestionActor, importId: string) {
    const accounts = await readSuggestionActor(tx, this.rbac, actor, ALLOCATE_PERMISSION);
    // An unknown, malformed or foreign id is the same 404, checked after authorization.
    if (!UUID.test(importId)) notFound();
    const statement = await tx.bankStatementImport.findFirst({
      where: { id: importId, merchant_id: actor.merchantId },
      select: { id: true, status: true },
    });
    if (!statement) notFound();
    if (statement.status !== 'STAGED') {
      throw new CanonicalApiException(
        409,
        'IMPORT_NOT_STAGED',
        'Sao kê bị chặn do lỗi dữ liệu, không thể gợi ý khớp'
      );
    }
    // D2: inbound, non-error, non-duplicate lines only; the CHECKs make them complete.
    const rows = await tx.bankStatementImportLine.findMany({
      where: {
        import_id: statement.id,
        merchant_id: actor.merchantId,
        status: { not: 'ERROR' },
        is_duplicate: false,
        direction: 'CREDIT',
        transaction_id: { not: null },
        posted_at: { not: null },
        amount_vnd: { not: null },
      },
      orderBy: { row_number: 'asc' },
      select: {
        row_number: true,
        transaction_id: true,
        posted_at: true,
        amount_vnd: true,
        transfer_reference: true,
        counterparty_name_masked: true,
      },
    });
    const lines = rows.map((r) => ({
      row_number: r.row_number,
      transaction_id: r.transaction_id!,
      posted_at: r.posted_at!,
      amount_vnd: safeVnd(r.amount_vnd!),
      transfer_reference: r.transfer_reference,
      counterparty_name_masked: r.counterparty_name_masked,
    }));
    const amounts = [...new Set(lines.map((l) => l.amount_vnd))];
    const batches = await this.batches(tx, actor.merchantId, accounts, amounts);
    const suggested = lines
      .map((line) => ({ line, candidates: suggestBatches(line, batches) }))
      .filter((s) => s.candidates.length);
    return {
      import_id: statement.id,
      requires_confirmation: true as const,
      eligible_line_count: lines.length,
      suggested_line_count: suggested.length,
      lines: suggested.slice(0, SUGGESTED_LINES).map(({ line, candidates }) => ({
        row_number: line.row_number,
        transaction_id: line.transaction_id,
        posted_at: line.posted_at.toISOString(),
        amount_vnd: line.amount_vnd,
        counterparty_name_masked: line.counterparty_name_masked,
        candidates: candidates.slice(0, MAX_CANDIDATES),
        candidates_truncated: candidates.length > MAX_CANDIDATES,
      })),
      lines_truncated: suggested.length > SUGGESTED_LINES,
    };
  }

  /**
   * D3/D6: every batch of the shop's STAGED carrier statements for an account in scope, one row per
   * (account, reference) from that account's latest revision, whose net transfer (COD minus fees)
   * equals one of the given amounts. Filtering by amount happens after the latest revision is
   * chosen, so an older revision never stands in for a changed batch.
   */
  private async batches(
    tx: Tx,
    merchantId: string,
    accounts: string[],
    amounts: number[]
  ): Promise<BatchFacts[]> {
    if (!accounts.length || !amounts.length) return [];
    const rows = await tx.$queryRaw<BatchRow[]>`
      SELECT b.* FROM (
        SELECT DISTINCT ON (i.carrier_account_id, l.batch_ref)
          i.carrier_account_id::text AS carrier_account_id,
          a.carrier_code::text AS carrier_code,
          i.id::text AS carrier_statement_import_id,
          l.batch_ref AS batch_ref,
          (SUM(l.cod_vnd) - SUM(l.fee_total_vnd))::bigint AS net_vnd,
          to_char(MAX(l.reported_on), 'YYYY-MM-DD') AS batch_date
        FROM carrier_statement_imports i
        JOIN carrier_statement_import_lines l
          ON l.import_id = i.id AND l.merchant_id = i.merchant_id
        JOIN carrier_accounts a ON a.id = i.carrier_account_id AND a.merchant_id = i.merchant_id
        WHERE i.merchant_id = ${merchantId}::uuid
          AND i.status = 'STAGED'
          AND l.status <> 'ERROR'
          AND l.batch_ref IS NOT NULL
          AND i.carrier_account_id = ANY(${accounts}::uuid[])
        GROUP BY i.carrier_account_id, a.carrier_code, i.id, i.revision, l.batch_ref
        ORDER BY i.carrier_account_id, l.batch_ref, i.revision DESC
      ) b
      WHERE b.net_vnd = ANY(${amounts.map(String)}::bigint[]) AND b.batch_date IS NOT NULL`;
    return rows.map((r) => ({ ...r, net_vnd: safeVnd(r.net_vnd) }));
  }
}
