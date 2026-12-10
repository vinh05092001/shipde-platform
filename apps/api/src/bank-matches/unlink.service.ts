import { Inject, Injectable } from '@nestjs/common';
import { Prisma, type BankReferenceUnlink as UnlinkRow } from '@prisma/client';
import type { BankReferenceUnlink } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import {
  accountInScope,
  assertSession,
  type AllocationActor,
} from '../bank-allocations/allocation-scope';
import { UUID } from '../bank-statements/bank-statement-input';
import { PrismaService } from '../prisma/prisma.service';
import { RbacService } from '../rbac/rbac.service';
import { ALLOCATE_PERMISSION } from './bank-matches.service';
import { matchNotFound } from './match-list-input';
import type { UnlinkInput, UnlinkReason } from './unlink-input';
import { requireCapability } from '../auth/capability-gate';

/** D13: the Finance approver grant (as FEAT-BNK-03 D12): Owner and Finance, not Accountant. */
export const UNLINK_PERMISSIONS = [ALLOCATE_PERMISSION, 'reconciliation:approve_rate_policy'];

/** FEAT-BNK-01 A2: a Finance approver removes an exact-reference link, keeping it as an unlink. */
@Injectable()
export class UnlinkService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  async unlink(
    actor: AllocationActor,
    matchId: string,
    input: UnlinkInput,
    correlationId: string
  ): Promise<{ created: boolean; data: BankReferenceUnlink }> {
    const { merchantId, userId } = actor;
    try {
      return await this.db.$transaction(
        async (tx) => {
          // D14: the run's shop lock, so an unlink and a run of one shop never interleave and a
          // run that waited sees the unlink (READ COMMITTED) and does not link it again (D15).
          await tx.$queryRaw`SELECT id FROM merchants WHERE id = ${merchantId}::uuid FOR NO KEY UPDATE`;
          await this.rbac.lockAndAuthorizeActor(tx, actor, UNLINK_PERMISSIONS);
          await assertSession(tx, actor);
          await requireCapability(tx, merchantId, 'COD_BANK_RECONCILIATION', actor);
          if (!UUID.test(matchId)) matchNotFound('match_id');
          const id = matchId.toLowerCase();
          const row = await tx.bankReferenceMatch.findFirst({
            where: { id, merchant_id: merchantId },
          });
          if (!row) {
            const done = await tx.bankReferenceUnlink.findFirst({
              where: { match_id: id, merchant_id: merchantId },
            });
            if (!done || !(await accountInScope(tx, actor, done.carrier_account_id))) {
              matchNotFound('match_id');
            }
            if (done.reason_code !== input.reason_code || done.note !== input.note) {
              const message = 'Liên kết này đã được gỡ với lý do khác';
              throw new CanonicalApiException(409, 'MATCH_UNLINKED', message, false);
            }
            return { created: false, data: view(done) };
          }
          if (!(await accountInScope(tx, actor, row.carrier_account_id))) matchNotFound('match_id');
          // D14: every field of the link is kept, then the live link is deleted.
          const unlink = await tx.bankReferenceUnlink.create({
            data: {
              match_id: row.id,
              merchant_id: merchantId,
              bank_line_id: row.bank_line_id,
              transaction_id: row.transaction_id,
              carrier_account_id: row.carrier_account_id,
              carrier_statement_import_id: row.carrier_statement_import_id,
              batch_ref: row.batch_ref,
              match_kind: row.match_kind,
              matched_by: row.matched_by,
              matched_at: row.created_at,
              unlinked_by: userId,
              reason_code: input.reason_code,
              note: input.note,
            },
          });
          const deleted = await tx.bankReferenceMatch.deleteMany({
            where: { id: row.id, merchant_id: merchantId },
          });
          if (deleted.count !== 1) matchNotFound('match_id');
          // D16 (D9 masking): ids and the reason code only; no transaction id, reference or note.
          await tx.auditLog.create({
            data: {
              merchant_id: merchantId,
              user_id: userId,
              actor: userId,
              action: 'bank_reference_match.unlinked',
              entity_type: 'bank_reference_match',
              entity_id: row.id,
              old_value: {
                bank_line_id: row.bank_line_id,
                carrier_account_id: row.carrier_account_id,
                carrier_statement_import_id: row.carrier_statement_import_id,
                matched_by: row.matched_by,
              },
              new_value: { unlinked: true, reason_code: input.reason_code },
              reason: UUID.test(correlationId) ? `correlation_id:${correlationId}` : null,
            },
          });
          return { created: true, data: view(unlink) };
        },
        {
          isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
          maxWait: 10_000,
          timeout: 20_000,
        }
      );
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        const message = 'Liên kết vừa được gỡ, hãy thử lại';
        throw new CanonicalApiException(409, 'CONFLICT', message, true);
      }
      throw err;
    }
  }
}

function view(row: UnlinkRow): BankReferenceUnlink {
  return {
    match_id: row.match_id,
    bank_line_id: row.bank_line_id,
    transaction_id: row.transaction_id,
    carrier_account_id: row.carrier_account_id,
    carrier_statement_import_id: row.carrier_statement_import_id,
    batch_ref: row.batch_ref,
    // FEAT-BNK-02 D14: the stored kind, EXACT_REFERENCE or a confirmed suggestion's SUGGESTED.
    match_kind: row.match_kind as BankReferenceUnlink['match_kind'],
    matched_by: row.matched_by,
    matched_at: row.matched_at.toISOString(),
    unlinked_by: row.unlinked_by,
    unlinked_at: row.unlinked_at.toISOString(),
    reason_code: row.reason_code as UnlinkReason,
    note: row.note,
  };
}
