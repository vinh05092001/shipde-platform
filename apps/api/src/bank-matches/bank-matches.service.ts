import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { BankExactMatchRun } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { UUID } from '../bank-statements/bank-statement-input';
import { accountScope } from '../carrier-accounts/carrier-account-scope';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import {
  countOutcomes,
  decideExactMatches,
  EXACT_REFERENCE,
  type BatchHit,
} from './exact-reference-match';
import { requireCapability } from '../auth/capability-gate';

/** D7: the RBAC matrix "Allocate bank receipt" grant (Owner, Accountant, Finance). */
export const ALLOCATE_PERMISSION = 'reconciliation:allocate_bank_receipt';
/** The response lists the outcome of the first eligible lines; the counts cover every line. */
export const OUTCOME_LINES = 100;
/** Transaction ids per existing-match lookup (bind parameter budget). */
const LOOKUP_CHUNK = 1000;

export type MatchActor = ActorContext & { merchantId: string; userId: string };
type Tx = Prisma.TransactionClient;

function notFound(): never {
  throw new CanonicalApiException(404, 'RESOURCE_NOT_FOUND', 'Không tìm thấy sao kê ngân hàng');
}

/** FEAT-BNK-01 A1: link inbound bank transactions to the one carrier batch their reference names. */
@Injectable()
export class BankMatchesService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  async runExactMatch(
    actor: MatchActor,
    importId: string,
    correlationId: string
  ): Promise<BankExactMatchRun> {
    const { merchantId, userId } = actor;
    try {
      return await this.db.$transaction(
        async (tx) => {
          // D8: the shop lock (taken by both statement imports too) serializes runs; READ COMMITTED
          // lets each statement after the lock see imports and matches committed while it waited.
          await tx.$queryRaw`SELECT id FROM merchants WHERE id = ${merchantId}::uuid FOR NO KEY UPDATE`;
          await this.rbac.lockAndAuthorizeActor(tx, actor, [ALLOCATE_PERMISSION]);
          await requireCapability(tx, merchantId, 'COD_BANK_RECONCILIATION', actor);
          // An unknown, malformed or foreign id is the same 404, checked after authorization.
          if (!UUID.test(importId)) notFound();
          const statement = await tx.bankStatementImport.findFirst({
            where: { id: importId, merchant_id: merchantId },
            select: { id: true, status: true },
          });
          if (!statement) notFound();
          if (statement.status !== 'STAGED') {
            throw new CanonicalApiException(
              409,
              'IMPORT_NOT_STAGED',
              'Sao kê bị chặn do lỗi dữ liệu, không thể khớp'
            );
          }
          const rows = await tx.bankStatementImportLine.findMany({
            where: {
              import_id: statement.id,
              merchant_id: merchantId,
              status: { not: 'ERROR' },
              is_duplicate: false,
              direction: 'CREDIT',
              transfer_reference: { not: null },
              transaction_id: { not: null },
            },
            orderBy: { row_number: 'asc' },
            select: { id: true, row_number: true, transaction_id: true, transfer_reference: true },
          });
          const candidates = rows.map((r) => ({
            line_id: r.id,
            row_number: r.row_number,
            transaction_id: r.transaction_id!,
            transfer_reference: r.transfer_reference!,
          }));
          const ids = candidates.map((c) => c.transaction_id);
          const decisions = decideExactMatches(
            candidates,
            await this.batches(tx, merchantId, [
              ...new Set(rows.map((r) => r.transfer_reference!)),
            ]),
            await this.accountsInScope(tx, actor),
            await this.matchedTransactions(tx, merchantId, ids),
            await this.unlinkedTransactions(tx, merchantId, ids)
          );
          const created = decisions.filter((d) => d.outcome === 'MATCHED');
          if (created.length) {
            await tx.bankReferenceMatch.createMany({
              data: created.map(({ candidate, batch }) => ({
                merchant_id: merchantId,
                bank_line_id: candidate.line_id,
                transaction_id: candidate.transaction_id,
                carrier_account_id: batch!.carrier_account_id,
                carrier_statement_import_id: batch!.carrier_statement_import_id,
                batch_ref: batch!.batch_ref,
                match_kind: EXACT_REFERENCE,
                matched_by: userId,
              })),
            });
          }
          const counts = countOutcomes(decisions);
          // D9: masked audit: counts only; no transaction id, reference, batch or amount.
          await tx.auditLog.create({
            data: {
              merchant_id: merchantId,
              user_id: userId,
              actor: userId,
              action: 'bank_reference_match.exact_run',
              entity_type: 'bank_statement_import',
              entity_id: statement.id,
              new_value: { match_kind: EXACT_REFERENCE, ...counts },
              reason: UUID.test(correlationId) ? `correlation_id:${correlationId}` : null,
            },
          });
          return {
            import_id: statement.id,
            match_kind: EXACT_REFERENCE,
            ...counts,
            outcomes: decisions.slice(0, OUTCOME_LINES).map((d) => ({
              row_number: d.candidate.row_number,
              transaction_id: d.candidate.transaction_id,
              outcome: d.outcome,
              batch: d.batch && {
                carrier_account_id: d.batch.carrier_account_id,
                carrier_statement_import_id: d.batch.carrier_statement_import_id,
                batch_ref: d.batch.batch_ref,
              },
            })),
            outcomes_truncated: decisions.length > OUTCOME_LINES,
          };
        },
        {
          isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
          maxWait: 10_000,
          timeout: 60_000,
        }
      );
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        throw new CanonicalApiException(
          409,
          'CONFLICT',
          'Giao dịch vừa được khớp, hãy thử lại',
          true
        );
      }
      throw err;
    }
  }

  /**
   * D4: every batch of the shop's STAGED carrier statements whose reference equals one of the
   * given references, one row per (account, reference), from that account's latest revision.
   */
  private async batches(tx: Tx, merchantId: string, refs: string[]): Promise<BatchHit[]> {
    if (!refs.length) return [];
    return tx.$queryRaw<BatchHit[]>`
      SELECT DISTINCT ON (i.carrier_account_id, l.batch_ref)
        i.carrier_account_id::text AS carrier_account_id,
        l.batch_ref AS batch_ref,
        i.id::text AS carrier_statement_import_id
      FROM carrier_statement_import_lines l
      JOIN carrier_statement_imports i ON i.id = l.import_id AND i.merchant_id = l.merchant_id
      WHERE l.merchant_id = ${merchantId}::uuid
        AND i.status = 'STAGED'
        AND l.status <> 'ERROR'
        AND l.batch_ref = ANY(${refs}::text[])
      ORDER BY i.carrier_account_id, l.batch_ref, i.revision DESC`;
  }

  /** D6: carrier accounts the actor may see, by the same grants as the carrier statement import. */
  private async accountsInScope(tx: Tx, actor: MatchActor): Promise<Set<string>> {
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
    if (!user || user.role === 'PLATFORM_ADMIN') return new Set();
    const { role, custom_role_id, ...scopes } = user;
    const scope = accountScope({ owner: role === 'OWNER' && !custom_role_id, ...scopes });
    const accounts = await tx.carrierAccount.findMany({
      where: { AND: [{ merchant_id: actor.merchantId }, scope] },
      select: { id: true },
    });
    return new Set(accounts.map((a) => a.id));
  }

  private async matchedTransactions(tx: Tx, merchantId: string, ids: string[]) {
    const matched = new Set<string>();
    for (let i = 0; i < ids.length; i += LOOKUP_CHUNK) {
      const rows = await tx.bankReferenceMatch.findMany({
        where: { merchant_id: merchantId, transaction_id: { in: ids.slice(i, i + LOOKUP_CHUNK) } },
        select: { transaction_id: true },
      });
      for (const r of rows) matched.add(r.transaction_id);
    }
    return matched;
  }

  /** A2 D15: transactions a person unlinked; the run never links them again. */
  private async unlinkedTransactions(tx: Tx, merchantId: string, ids: string[]) {
    const unlinked = new Set<string>();
    for (let i = 0; i < ids.length; i += LOOKUP_CHUNK) {
      const rows = await tx.bankReferenceUnlink.findMany({
        where: { merchant_id: merchantId, transaction_id: { in: ids.slice(i, i + LOOKUP_CHUNK) } },
        select: { transaction_id: true },
      });
      for (const r of rows) unlinked.add(r.transaction_id);
    }
    return unlinked;
  }
}
