import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { BankMatchSuggestionList } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { UUID } from '../bank-statements/bank-statement-input';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import { readSuggestionActor } from './suggestion-actor';
import { readBatches, safeVnd } from './suggestion-batches';
import { MAX_CANDIDATES, suggestBatches } from './suggestion-rules';

export { safeVnd } from './suggestion-batches';

/** D8: the RBAC matrix "Allocate bank receipt" grant: the person who will confirm a suggestion. */
export const ALLOCATE_PERMISSION = 'reconciliation:allocate_bank_receipt';
/** D9: the response lists the first suggested lines in row order; the counts cover every line. */
export const SUGGESTED_LINES = 100;

export type SuggestionActor = ActorContext & { merchantId: string; userId: string };
type Tx = Prisma.TransactionClient;

function notFound(): never {
  throw new CanonicalApiException(404, 'RESOURCE_NOT_FOUND', 'Không tìm thấy sao kê ngân hàng');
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
    // D2: inbound, non-error, non-duplicate lines only; the CHECKs make them complete. A2 (D15): a
    // line with a live link of either kind is decided and no longer eligible.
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
        reference_match: { is: null },
      },
      orderBy: { row_number: 'asc' },
      select: {
        id: true,
        row_number: true,
        transaction_id: true,
        posted_at: true,
        amount_vnd: true,
        transfer_reference: true,
        counterparty_name_masked: true,
      },
    });
    const lines = rows.map((r) => ({
      id: r.id,
      row_number: r.row_number,
      transaction_id: r.transaction_id!,
      posted_at: r.posted_at!,
      amount_vnd: safeVnd(r.amount_vnd!),
      transfer_reference: r.transfer_reference,
      counterparty_name_masked: r.counterparty_name_masked,
    }));
    const amounts = [...new Set(lines.map((l) => l.amount_vnd))];
    const batches = await readBatches(tx, actor.merchantId, accounts, amounts);
    const rejected = await this.rejected(tx, actor.merchantId, statement.id);
    const suggested = lines
      .map((line) => ({
        line,
        candidates: suggestBatches(line, batches).filter(
          (c) => !rejected.has(candidateKey(line.id, c.carrier_account_id, c.batch_ref))
        ),
      }))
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

  /** D15: the candidates a person rejected on this import's lines; the read omits them. */
  private async rejected(tx: Tx, merchantId: string, importId: string): Promise<Set<string>> {
    const rows = await tx.bankMatchSuggestionRejection.findMany({
      where: { merchant_id: merchantId, bank_line: { import_id: importId } },
      select: { bank_line_id: true, carrier_account_id: true, batch_ref: true },
    });
    return new Set(
      rows.map((r) => candidateKey(r.bank_line_id, r.carrier_account_id, r.batch_ref))
    );
  }
}

function candidateKey(lineId: string, accountId: string, batchRef: string): string {
  return JSON.stringify([lineId, accountId, batchRef]);
}
