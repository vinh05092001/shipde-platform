import { Inject, Injectable } from '@nestjs/common';
import { Prisma, type BankAllocationReversal as ReversalRow } from '@prisma/client';
import type { BankAllocationReversal } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { UUID } from '../bank-statements/bank-statement-input';
import { PrismaService } from '../prisma/prisma.service';
import { RbacService } from '../rbac/rbac.service';
import { assertBatchPeriodOpen } from '../settlement-periods/closed-period-guard';
import type { ReversalInput, ReversalReason } from './allocation-reversal-input';
import { safeVnd } from './allocation-rules';
import { accountInScope, assertSession, notFound, type AllocationActor } from './allocation-scope';
import { ALLOCATE_PERMISSION } from './bank-allocations.service';
import { requireCapability } from '../auth/capability-gate';

/** D12: the Finance approver grant (as FEAT-BAT-03 reopen): Owner and Finance, not Accountant. */
export const REVERSE_PERMISSION = 'reconciliation:approve_rate_policy';
export const REVERSE_PERMISSIONS = [ALLOCATE_PERMISSION, REVERSE_PERMISSION];

/** D14: an unknown, foreign or out-of-scope link is this one identical 404. */
function linkNotFound(): never {
  return notFound('allocation_id');
}

/** FEAT-BNK-03 A2: a Finance approver reverses a confirmed allocation, freeing its amount. */
@Injectable()
export class AllocationReversalService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  async reverse(
    actor: AllocationActor,
    allocationId: string,
    input: ReversalInput,
    correlationId: string
  ): Promise<{ created: boolean; data: BankAllocationReversal }> {
    const { merchantId, userId } = actor;
    try {
      return await this.db.$transaction(
        async (tx) => {
          await this.rbac.lockAndAuthorizeActor(tx, actor, REVERSE_PERMISSIONS);
          await assertSession(tx, actor);
          await requireCapability(tx, merchantId, 'COD_BANK_RECONCILIATION', actor);
          // D14: the link row lock serializes reversals of this link; a request that waited
          // finds the link gone (READ COMMITTED) and the reversal committed meanwhile.
          const locked = await tx.$queryRaw<Array<{ id: string }>>`
            SELECT id::text AS id FROM bank_allocations
            WHERE id = ${allocationId}::uuid AND merchant_id = ${merchantId}::uuid
            FOR UPDATE`;
          const row = locked.length
            ? await tx.bankAllocation.findFirst({
                where: { id: allocationId, merchant_id: merchantId },
              })
            : null;
          if (!row) {
            const done = await tx.bankAllocationReversal.findFirst({
              where: { allocation_id: allocationId, merchant_id: merchantId },
            });
            if (!done || !(await accountInScope(tx, actor, done.carrier_account_id)))
              linkNotFound();
            if (done.reason_code !== input.reason_code || done.note !== input.note) {
              const message = 'Phân bổ này đã được hủy với lý do khác';
              throw new CanonicalApiException(409, 'ALLOCATION_REVERSED', message, false);
            }
            return { created: false, data: view(done) };
          }
          if (!(await accountInScope(tx, actor, row.carrier_account_id))) linkNotFound();
          // FEAT-BAT-03 D10/D12: a link of a batch in a CLOSED period stays; a replay is above.
          await assertBatchPeriodOpen(tx, merchantId, row.carrier_account_id, row.batch_ref);
          // D13: every field of the link is kept, then the live link is deleted.
          const reversal = await tx.bankAllocationReversal.create({
            data: {
              allocation_id: row.id,
              merchant_id: merchantId,
              bank_line_id: row.bank_line_id,
              carrier_account_id: row.carrier_account_id,
              batch_ref: row.batch_ref,
              carrier_statement_import_id: row.carrier_statement_import_id,
              amount_vnd: row.amount_vnd,
              allocated_by: row.allocated_by,
              allocated_at: row.created_at,
              reversed_by: userId,
              reason_code: input.reason_code,
              note: input.note,
            },
          });
          const deleted = await tx.bankAllocation.deleteMany({
            where: { id: row.id, merchant_id: merchantId },
          });
          if (deleted.count !== 1) linkNotFound();
          // D15: ids, amount and reason code only; the free-text note stays in the reversal row.
          await tx.auditLog.create({
            data: {
              merchant_id: merchantId,
              user_id: userId,
              actor: userId,
              action: 'bank_allocation.reversed',
              entity_type: 'bank_allocation',
              entity_id: row.id,
              old_value: {
                bank_line_id: row.bank_line_id,
                carrier_account_id: row.carrier_account_id,
                carrier_statement_import_id: row.carrier_statement_import_id,
                amount_vnd: safeVnd(row.amount_vnd),
                allocated_by: row.allocated_by,
              },
              new_value: { reversed: true, reason_code: input.reason_code },
              reason: UUID.test(correlationId) ? `correlation_id:${correlationId}` : null,
            },
          });
          return { created: true, data: view(reversal) };
        },
        {
          isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
          maxWait: 10_000,
          timeout: 20_000,
        }
      );
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        throw new CanonicalApiException(409, 'CONFLICT', 'Phân bổ vừa được hủy, hãy thử lại', true);
      }
      throw err;
    }
  }
}

function view(row: ReversalRow): BankAllocationReversal {
  return {
    allocation_id: row.allocation_id,
    bank_line_id: row.bank_line_id,
    carrier_account_id: row.carrier_account_id,
    batch_ref: row.batch_ref,
    carrier_statement_import_id: row.carrier_statement_import_id,
    amount_vnd: safeVnd(row.amount_vnd),
    allocated_by: row.allocated_by,
    allocated_at: row.allocated_at.toISOString(),
    reversed_by: row.reversed_by,
    reversed_at: row.reversed_at.toISOString(),
    reason_code: row.reason_code as ReversalReason,
    note: row.note,
  };
}
