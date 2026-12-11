import { createHash } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { Prisma, type BankAllocation as AllocationRow } from '@prisma/client';
import type { BankAllocation } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { UUID } from '../bank-statements/bank-statement-input';
import { PrismaService } from '../prisma/prisma.service';
import { RbacService } from '../rbac/rbac.service';
import {
  assertBatchPeriodOpen,
  lockBatchReference,
} from '../settlement-periods/closed-period-guard';
import type { AllocationInput } from './allocation-input';
import { refused, refuseAllocation, safeVnd, type AllocationTotals } from './allocation-rules';
import {
  accountInScope,
  assertSession,
  batchNotFound,
  notFound,
  type AllocationActor,
  type Tx,
} from './allocation-scope';
import { requireCapability } from '../auth/capability-gate';

export type { AllocationActor } from './allocation-scope';

/** D7: the RBAC matrix "Allocate bank receipt" grant (Owner, Finance, Accountant). */
export const ALLOCATE_PERMISSION = 'reconciliation:allocate_bank_receipt';

interface LineRow {
  transaction_id: string | null;
  amount_vnd: bigint | null;
  direction: string | null;
  status: string;
  is_duplicate: boolean;
  import_status: string;
}

interface BatchRow {
  carrier_statement_import_id: string | null;
  net_vnd: bigint | null;
  pending_statement_import_id: string | null;
}

/** FEAT-BNK-03 A1: confirm the allocation of part of an inbound bank line to a carrier batch. */
@Injectable()
export class BankAllocationsService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  async allocate(
    actor: AllocationActor,
    input: AllocationInput,
    key: string,
    correlationId: string
  ) {
    const { merchantId, userId } = actor;
    const requestHash = createHash('sha256')
      .update(
        JSON.stringify([
          input.bank_line_id,
          input.carrier_account_id,
          input.batch_ref,
          String(input.amount_vnd),
        ])
      )
      .digest('hex');
    try {
      return await this.db.$transaction(
        async (tx) => {
          await this.rbac.lockAndAuthorizeActor(tx, actor, [ALLOCATE_PERMISSION]);
          await assertSession(tx, actor);
          await requireCapability(tx, merchantId, 'COD_BANK_RECONCILIATION', actor);
          // Serialize the shop's key even when two requests target different lines or batches.
          // Take it before either data lock. READ COMMITTED gives the waiter a fresh receipt read.
          const lockKey = `bnk03-command:${merchantId}:${key}`;
          await tx.$queryRaw`SELECT 1 AS command_locked FROM pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`;
          // D5: serialize allocations from this line while permitting the reversal's FK key-share lock.
          const [line] = await tx.$queryRaw<LineRow[]>`
            SELECT l.transaction_id, l.amount_vnd, l.direction, l.status, l.is_duplicate,
                   i.status AS import_status
            FROM bank_statement_import_lines l
            JOIN bank_statement_imports i ON i.id = l.import_id AND i.merchant_id = l.merchant_id
            WHERE l.id = ${input.bank_line_id}::uuid AND l.merchant_id = ${merchantId}::uuid
            FOR NO KEY UPDATE OF l`;
          if (!line) notFound('bank_line_id');
          // A receipt can outlive its link, but cannot bypass current grants.
          if (!(await accountInScope(tx, actor, input.carrier_account_id))) batchNotFound();
          const receipt = await tx.bankAllocationCommand.findUnique({
            where: {
              merchant_id_idempotency_key: { merchant_id: merchantId, idempotency_key: key },
            },
            select: { request_hash: true, result_snapshot: true },
          });
          if (receipt) {
            if (receipt.request_hash !== requestHash) {
              throw new CanonicalApiException(
                409,
                'IDEMPOTENCY_CONFLICT',
                'Mã yêu cầu này đã được dùng cho lần phân bổ khác',
                false
              );
            }
            // This is the recorded result, not a claim that the allocation is still active.
            return { created: false, data: receipt.result_snapshot as BankAllocation };
          }
          const recordResult = async (data: BankAllocation) => {
            await tx.bankAllocationCommand.create({
              data: {
                merchant_id: merchantId,
                bank_line_id: input.bank_line_id,
                idempotency_key: key,
                request_hash: requestHash,
                result_snapshot: data,
              },
              select: { merchant_id: true },
            });
            return data;
          };
          if (line.import_status !== 'STAGED') {
            throw new CanonicalApiException(409, 'IMPORT_NOT_STAGED', 'Sao kê bị chặn', false);
          }
          if (line.status === 'ERROR' || line.is_duplicate || line.direction !== 'CREDIT') {
            const message = 'Chỉ phân bổ giao dịch nhận tiền hợp lệ, không trùng lặp';
            throw new CanonicalApiException(409, 'LINE_NOT_ELIGIBLE', message, false);
          }
          // D5: then the batch lock serializes every allocation to this batch. Locks are always
          // taken line first, then batch, and each request takes one of each, so no cycle forms.
          // FEAT-BAT-03 D11: the same reference lock promotion and registration take.
          await lockBatchReference(tx, merchantId, input.carrier_account_id, input.batch_ref);
          // Read after the lock: READ COMMITTED gives this statement a fresh snapshot, so a
          // request that waited checks against the revision committed meanwhile, not a stale net.
          const batch = await this.findBatch(tx, merchantId, input);
          if (!batch?.carrier_statement_import_id) {
            await assertBatchPeriodOpen(tx, merchantId, input.carrier_account_id, input.batch_ref);
            batchNotFound();
          }
          const totals = await this.totals(tx, merchantId, input, line.amount_vnd, batch.net_vnd);
          const link = {
            merchant_id: merchantId,
            bank_line_id: input.bank_line_id,
            carrier_account_id: input.carrier_account_id,
            batch_ref: input.batch_ref,
          };
          const same = await tx.bankAllocation.findFirst({ where: link });
          if (same) {
            // D6: the same link with the same amount is a replay; another amount is a conflict.
            if (same.amount_vnd !== BigInt(input.amount_vnd)) {
              const message = 'Liên kết này đã được phân bổ với số tiền khác';
              throw new CanonicalApiException(409, 'ALLOCATION_EXISTS', message, false);
            }
            return {
              created: false,
              data: await recordResult(view(same, line.transaction_id!, totals)),
            };
          }
          // FEAT-BAT-03 D10/D12: a new link to a batch of a CLOSED period is refused; replays above.
          await assertBatchPeriodOpen(tx, merchantId, input.carrier_account_id, input.batch_ref);
          const refusal = refuseAllocation(input.amount_vnd, totals);
          if (refusal) refused(refusal);
          const row = await tx.bankAllocation.create({
            data: {
              ...link,
              carrier_statement_import_id: batch.carrier_statement_import_id,
              amount_vnd: BigInt(input.amount_vnd),
              allocated_by: userId,
            },
          });
          const after = {
            ...totals,
            line_allocated_vnd: totals.line_allocated_vnd + input.amount_vnd,
            batch_allocated_vnd: totals.batch_allocated_vnd + input.amount_vnd,
          };
          // D7: structured audit with ids and amounts only; no transaction id or reference.
          await tx.auditLog.create({
            data: {
              merchant_id: merchantId,
              user_id: userId,
              actor: userId,
              action: 'bank_allocation.created',
              entity_type: 'bank_allocation',
              entity_id: row.id,
              new_value: {
                bank_line_id: row.bank_line_id,
                carrier_account_id: row.carrier_account_id,
                carrier_statement_import_id: row.carrier_statement_import_id,
                amount_vnd: input.amount_vnd,
                line_allocated_vnd: after.line_allocated_vnd,
                batch_allocated_vnd: after.batch_allocated_vnd,
              },
              reason: UUID.test(correlationId) ? `correlation_id:${correlationId}` : null,
            },
          });
          return {
            created: true,
            data: await recordResult(view(row, line.transaction_id!, after)),
          };
        },
        {
          isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
          maxWait: 10_000,
          timeout: 20_000,
        }
      );
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        throw new CanonicalApiException(409, 'CONFLICT', 'Phân bổ vừa được ghi, hãy thử lại', true);
      }
      throw err;
    }
  }

  /** D4: latest staged revision for an open/unattached batch, or its immutable close-time pin. */
  async findBatch(
    tx: Tx,
    merchantId: string,
    input: Pick<AllocationInput, 'carrier_account_id' | 'batch_ref'>
  ): Promise<BatchRow | undefined> {
    const [batch] = await tx.$queryRaw<BatchRow[]>`
      WITH closed AS (
        SELECT b.closed_statement_import_id
        FROM settlement_batches b
        JOIN audit_periods p ON p.id = b.period_id AND p.merchant_id = b.merchant_id
        WHERE b.merchant_id = ${merchantId}::uuid AND p.status = 'CLOSED'
          AND b.carrier_account_id = ${input.carrier_account_id}::uuid
          AND b.external_batch_ref = ${input.batch_ref}
      ), candidates AS (
        SELECT i.id, i.revision
        FROM carrier_statement_imports i
        WHERE i.merchant_id = ${merchantId}::uuid
          AND i.carrier_account_id = ${input.carrier_account_id}::uuid
          AND i.status = 'STAGED'
          AND EXISTS (
            SELECT 1 FROM carrier_statement_import_lines l
            WHERE l.import_id = i.id AND l.merchant_id = i.merchant_id
              AND l.batch_ref = ${input.batch_ref} AND l.status <> 'ERROR')
      ), effective AS (
        SELECT i.id, i.revision FROM candidates i
        WHERE NOT EXISTS (SELECT 1 FROM closed) OR i.id = (SELECT closed_statement_import_id FROM closed)
        ORDER BY i.revision DESC
        LIMIT 1
      )
      SELECT (SELECT id::text FROM effective) AS carrier_statement_import_id,
             (SELECT (SUM(l.cod_vnd) - SUM(l.fee_total_vnd))::bigint
              FROM effective e JOIN carrier_statement_import_lines l ON l.import_id = e.id
              WHERE l.merchant_id = ${merchantId}::uuid AND l.batch_ref = ${input.batch_ref}
                AND l.status <> 'ERROR') AS net_vnd,
             (SELECT i.id::text FROM candidates i
              WHERE EXISTS (SELECT 1 FROM closed)
                AND i.revision > COALESCE((SELECT revision FROM effective), 0)
              ORDER BY i.revision DESC LIMIT 1) AS pending_statement_import_id`;
    return batch;
  }

  /**
   * Read after both locks: READ COMMITTED sees every allocation committed while we waited. The line
   * total also counts FEAT-CAS-03 case recovery installments, which spend the same line under the
   * same line lock (FEAT-CAS-03 D15).
   */
  private async totals(
    tx: Tx,
    merchantId: string,
    input: AllocationInput,
    lineAmount: bigint | null,
    batchNet: bigint | null
  ): Promise<AllocationTotals> {
    const [sums] = await tx.$queryRaw<Array<{ line: bigint; batch: bigint }>>`
      SELECT
        (COALESCE(SUM(amount_vnd) FILTER (WHERE bank_line_id = ${input.bank_line_id}::uuid), 0)
          + (SELECT COALESCE(SUM(r.amount_vnd), 0) FROM finding_case_recoveries r
             WHERE r.merchant_id = ${merchantId}::uuid AND r.bank_line_id = ${input.bank_line_id}::uuid)
        )::bigint AS line,
        COALESCE(SUM(amount_vnd) FILTER (
          WHERE carrier_account_id = ${input.carrier_account_id}::uuid AND batch_ref = ${input.batch_ref}
        ), 0)::bigint AS batch
      FROM bank_allocations
      WHERE merchant_id = ${merchantId}::uuid
        AND (bank_line_id = ${input.bank_line_id}::uuid
          OR (carrier_account_id = ${input.carrier_account_id}::uuid AND batch_ref = ${input.batch_ref}))`;
    return {
      line_amount_vnd: safeVnd(lineAmount),
      line_allocated_vnd: safeVnd(sums.line),
      batch_net_vnd: safeVnd(batchNet, true),
      batch_allocated_vnd: safeVnd(sums.batch),
    };
  }
}

function view(row: AllocationRow, transactionId: string, t: AllocationTotals): BankAllocation {
  return {
    id: row.id,
    bank_line_id: row.bank_line_id,
    transaction_id: transactionId,
    carrier_account_id: row.carrier_account_id,
    batch_ref: row.batch_ref,
    carrier_statement_import_id: row.carrier_statement_import_id,
    amount_vnd: safeVnd(row.amount_vnd),
    allocated_by: row.allocated_by,
    created_at: row.created_at.toISOString(),
    line_amount_vnd: t.line_amount_vnd,
    line_allocated_vnd: t.line_allocated_vnd,
    line_remaining_vnd: t.line_amount_vnd - t.line_allocated_vnd,
    batch_net_vnd: t.batch_net_vnd,
    batch_allocated_vnd: t.batch_allocated_vnd,
    batch_remaining_vnd: t.batch_net_vnd - t.batch_allocated_vnd,
  };
}
