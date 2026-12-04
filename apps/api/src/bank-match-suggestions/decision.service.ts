import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { BankMatchSuggestionDecision } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import {
  accountInScope,
  assertSession,
  type AllocationActor,
  type Tx,
} from '../bank-allocations/allocation-scope';
import { UUID } from '../bank-statements/bank-statement-input';
import { PrismaService } from '../prisma/prisma.service';
import { RbacService } from '../rbac/rbac.service';
import { ALLOCATE_PERMISSION } from './bank-match-suggestions.service';
import type { DecisionInput } from './decision-input';
import { readBatches, safeVnd } from './suggestion-batches';
import { suggestBatches } from './suggestion-rules';

/** D14: the link kind a confirmed suggestion gets, next to FEAT-BNK-01's EXACT_REFERENCE. */
export const SUGGESTED = 'SUGGESTED' as const;

/** The line and the batch the decision names. */
type Base = Pick<
  BankMatchSuggestionDecision,
  'bank_line_id' | 'transaction_id' | 'carrier_account_id' | 'batch_ref'
>;

function notFound(field: 'import_id' | 'transaction_id' | 'carrier_account_id'): never {
  throw new CanonicalApiException(404, 'RESOURCE_NOT_FOUND', 'Không tìm thấy', false, undefined, [
    { field, code: 'NOT_FOUND', message: 'Không tìm thấy' },
  ]);
}

function conflict(code: string, message: string): never {
  throw new CanonicalApiException(409, code, message, false);
}

/** FEAT-BNK-02 A2: a person confirms a suggested batch as a link or rejects it (D11–D17). */
@Injectable()
export class SuggestionDecisionService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  async decide(
    actor: AllocationActor,
    importId: string,
    input: DecisionInput,
    correlationId: string
  ): Promise<BankMatchSuggestionDecision> {
    try {
      return await this.db.$transaction(
        (tx) => this.run(tx, actor, importId, input, correlationId),
        {
          isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
          maxWait: 10_000,
          timeout: 20_000,
        }
      );
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        const message = 'Gợi ý vừa được xử lý, hãy thử lại';
        throw new CanonicalApiException(409, 'CONFLICT', message, true);
      }
      throw err;
    }
  }

  private async run(
    tx: Tx,
    actor: AllocationActor,
    importId: string,
    input: DecisionInput,
    correlationId: string
  ): Promise<BankMatchSuggestionDecision> {
    const { merchantId, userId } = actor;
    // D12: the shop lock of the exact run and the unlink, then the grant and session under it.
    await tx.$queryRaw`SELECT id FROM merchants WHERE id = ${merchantId}::uuid FOR NO KEY UPDATE`;
    await this.rbac.lockAndAuthorizeActor(tx, actor, [ALLOCATE_PERMISSION]);
    await assertSession(tx, actor);
    // D13: an unknown, malformed or foreign import is one 404, checked after authorization.
    if (!UUID.test(importId)) notFound('import_id');
    const statement = await tx.bankStatementImport.findFirst({
      where: { id: importId.toLowerCase(), merchant_id: merchantId },
      select: { id: true, status: true },
    });
    if (!statement) notFound('import_id');
    if (statement.status !== 'STAGED') {
      conflict('IMPORT_NOT_STAGED', 'Sao kê bị chặn do lỗi dữ liệu, không thể quyết định gợi ý');
    }
    const line = await tx.bankStatementImportLine.findFirst({
      where: {
        import_id: statement.id,
        merchant_id: merchantId,
        transaction_id: input.transaction_id,
        status: { not: 'ERROR' },
        is_duplicate: false,
        direction: 'CREDIT',
        posted_at: { not: null },
        amount_vnd: { not: null },
      },
      select: {
        id: true,
        row_number: true,
        posted_at: true,
        amount_vnd: true,
        transfer_reference: true,
        counterparty_name_masked: true,
        reference_match: true,
      },
    });
    if (!line) notFound('transaction_id');
    if (!(await accountInScope(tx, actor, input.carrier_account_id))) {
      notFound('carrier_account_id');
    }
    const named = { carrier_account_id: input.carrier_account_id, batch_ref: input.batch_ref };
    const base = { bank_line_id: line.id, transaction_id: input.transaction_id, ...named };
    // D16: a decided line or candidate is a replay of the same decision or a 409.
    const link = line.reference_match;
    if (link) {
      const same =
        link.match_kind === SUGGESTED &&
        link.carrier_account_id === named.carrier_account_id &&
        link.batch_ref === named.batch_ref;
      if (input.decision !== 'CONFIRM' || !same) {
        conflict('LINE_ALREADY_LINKED', 'Giao dịch này đã được liên kết với bảng kê');
      }
      return confirmed(base, link, true);
    }
    const rejection = await tx.bankMatchSuggestionRejection.findFirst({
      where: { merchant_id: merchantId, bank_line_id: line.id, ...named },
    });
    if (rejection) {
      if (input.decision !== 'REJECT' || rejection.reason_code !== input.reason_code) {
        conflict('SUGGESTION_REJECTED', 'Gợi ý này đã bị từ chối');
      }
      return rejected(base, rejection, true);
    }
    // D13: recomputed under the lock with A1's read and rules, for the named account only.
    const facts = {
      row_number: line.row_number,
      transaction_id: input.transaction_id,
      posted_at: line.posted_at!,
      amount_vnd: safeVnd(line.amount_vnd!),
      transfer_reference: line.transfer_reference,
      counterparty_name_masked: line.counterparty_name_masked,
    };
    const batches = await readBatches(
      tx,
      merchantId,
      [named.carrier_account_id],
      [facts.amount_vnd]
    );
    const candidate = suggestBatches(facts, batches).find(
      (c) => c.carrier_account_id === named.carrier_account_id && c.batch_ref === named.batch_ref
    );
    if (!candidate) {
      conflict('SUGGESTION_NOT_AVAILABLE', 'Bảng kê này không còn là gợi ý cho giao dịch');
    }
    const ids = {
      bank_line_id: line.id,
      carrier_account_id: candidate.carrier_account_id,
      carrier_statement_import_id: candidate.carrier_statement_import_id,
    };
    const reason = UUID.test(correlationId) ? `correlation_id:${correlationId}` : null;
    const audit = { merchant_id: merchantId, user_id: userId, actor: userId, reason };
    if (input.decision === 'CONFIRM') {
      const created = await tx.bankReferenceMatch.create({
        data: {
          merchant_id: merchantId,
          transaction_id: input.transaction_id,
          batch_ref: candidate.batch_ref,
          match_kind: SUGGESTED,
          matched_by: userId,
          ...ids,
        },
      });
      // D17: ids and the kind only; no transaction id, batch reference, amount or payer.
      await tx.auditLog.create({
        data: {
          ...audit,
          action: 'bank_reference_match.suggestion_confirmed',
          entity_type: 'bank_reference_match',
          entity_id: created.id,
          new_value: { ...ids, match_kind: SUGGESTED },
        },
      });
      return confirmed(base, created, false);
    }
    const stored = await tx.bankMatchSuggestionRejection.create({
      data: {
        merchant_id: merchantId,
        batch_ref: candidate.batch_ref,
        reason_code: input.reason_code,
        rejected_by: userId,
        ...ids,
      },
    });
    await tx.auditLog.create({
      data: {
        ...audit,
        action: 'bank_match_suggestion.rejected',
        entity_type: 'bank_match_suggestion_rejection',
        entity_id: stored.id,
        new_value: { ...ids, reason_code: input.reason_code },
      },
    });
    return rejected(base, stored, false);
  }
}

function confirmed(
  base: Base,
  link: { id: string; carrier_statement_import_id: string; matched_by: string; created_at: Date },
  replayed: boolean
): BankMatchSuggestionDecision {
  return {
    decision: 'CONFIRM',
    replayed,
    ...base,
    carrier_statement_import_id: link.carrier_statement_import_id,
    match_id: link.id,
    rejection_id: null,
    reason_code: null,
    decided_by: link.matched_by,
    decided_at: link.created_at.toISOString(),
  };
}

function rejected(
  base: Base,
  row: {
    id: string;
    carrier_statement_import_id: string;
    reason_code: string;
    rejected_by: string;
    created_at: Date;
  },
  replayed: boolean
): BankMatchSuggestionDecision {
  return {
    decision: 'REJECT',
    replayed,
    ...base,
    carrier_statement_import_id: row.carrier_statement_import_id,
    match_id: null,
    rejection_id: row.id,
    reason_code: row.reason_code as BankMatchSuggestionDecision['reason_code'],
    decided_by: row.rejected_by,
    decided_at: row.created_at.toISOString(),
  };
}
