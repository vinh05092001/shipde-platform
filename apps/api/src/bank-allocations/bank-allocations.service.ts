import { Inject, Injectable } from '@nestjs/common';
import { Prisma, type BankAllocation as AllocationRow } from '@prisma/client';
import type { BankAllocation } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { UUID } from '../bank-statements/bank-statement-input';
import { accountScope } from '../carrier-accounts/carrier-account-scope';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import { isSessionExpired } from '../session/session.service';
import type { AllocationInput } from './allocation-input';
import { refused, refuseAllocation, safeVnd, type AllocationTotals } from './allocation-rules';

/** D7: the RBAC matrix "Allocate bank receipt" grant (Owner, Finance, Accountant). */
export const ALLOCATE_PERMISSION = 'reconciliation:allocate_bank_receipt';

export type AllocationActor = ActorContext & { merchantId: string; userId: string };
type Tx = Prisma.TransactionClient;

interface LineRow {
  transaction_id: string | null;
  amount_vnd: bigint | null;
  direction: string | null;
  status: string;
  is_duplicate: boolean;
  import_status: string;
}

interface BatchRow {
  carrier_statement_import_id: string;
  net_vnd: bigint | null;
}

function notFound(field: 'bank_line_id' | 'carrier_account_id'): never {
  throw new CanonicalApiException(404, 'RESOURCE_NOT_FOUND', 'Không tìm thấy', false, undefined, [
    { field, code: 'NOT_FOUND', message: 'Không tìm thấy' },
  ]);
}

/** D4: every way the batch is not found (account or reference) is this one identical 404. */
function batchNotFound(): never {
  return notFound('carrier_account_id');
}

/** FEAT-BNK-03 A1: confirm the allocation of part of an inbound bank line to a carrier batch. */
@Injectable()
export class BankAllocationsService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  async allocate(actor: AllocationActor, input: AllocationInput, correlationId: string) {
    const { merchantId, userId } = actor;
    try {
      return await this.db.$transaction(
        async (tx) => {
          await this.rbac.lockAndAuthorizeActor(tx, actor, [ALLOCATE_PERMISSION]);
          await this.assertSession(tx, actor);
          // D5: the line row lock serializes every allocation from this bank line.
          const [line] = await tx.$queryRaw<LineRow[]>`
            SELECT l.transaction_id, l.amount_vnd, l.direction, l.status, l.is_duplicate,
                   i.status AS import_status
            FROM bank_statement_import_lines l
            JOIN bank_statement_imports i ON i.id = l.import_id AND i.merchant_id = l.merchant_id
            WHERE l.id = ${input.bank_line_id}::uuid AND l.merchant_id = ${merchantId}::uuid
            FOR UPDATE OF l`;
          if (!line) notFound('bank_line_id');
          if (line.import_status !== 'STAGED') {
            throw new CanonicalApiException(409, 'IMPORT_NOT_STAGED', 'Sao kê bị chặn', false);
          }
          if (line.status === 'ERROR' || line.is_duplicate || line.direction !== 'CREDIT') {
            const message = 'Chỉ phân bổ giao dịch nhận tiền hợp lệ, không trùng lặp';
            throw new CanonicalApiException(409, 'LINE_NOT_ELIGIBLE', message, false);
          }
          await this.assertAccount(tx, actor, input);
          // D5: then the batch lock serializes every allocation to this batch. Locks are always
          // taken line first, then batch, and each request takes one of each, so no cycle forms.
          const key = `bnk03:${merchantId}:${input.carrier_account_id}:${input.batch_ref}`;
          await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
          // Read after the lock: READ COMMITTED gives this statement a fresh snapshot, so a
          // request that waited checks against the revision committed meanwhile, not a stale net.
          const batch = await this.latestBatch(tx, merchantId, input);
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
            return { created: false, data: view(same, line.transaction_id!, totals) };
          }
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
          return { created: true, data: view(row, line.transaction_id!, after) };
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

  /** The session can end between the guard and the transaction (inactivity included). */
  private async assertSession(tx: Tx, actor: AllocationActor) {
    const session = actor.sessionId
      ? await tx.deviceSession.findFirst({
          where: { id: actor.sessionId, user_id: actor.userId, merchant_id: actor.merchantId },
          select: {
            status: true,
            is_revoked: true,
            revoked_at: true,
            expires_at: true,
            last_active_at: true,
          },
        })
      : null;
    if (
      !session ||
      session.status !== 'ACTIVE' ||
      session.is_revoked ||
      session.revoked_at ||
      isSessionExpired(session, new Date())
    ) {
      const message = 'Phiên đăng nhập đã hết hạn hoặc không hợp lệ';
      throw new CanonicalApiException(401, 'SESSION_INVALID', message, false, 'LOGIN');
    }
  }

  /**
   * D4: the batch is read only when the account is inside the caller's grants. A foreign,
   * out-of-scope or unknown account and an unknown reference are the same 404.
   */
  private async assertAccount(tx: Tx, actor: AllocationActor, input: AllocationInput) {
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
    if (!user || user.role === 'PLATFORM_ADMIN') batchNotFound();
    const { role, custom_role_id, ...scopes } = user;
    const scope = accountScope({ owner: role === 'OWNER' && !custom_role_id, ...scopes });
    const account = await tx.carrierAccount.findFirst({
      where: { AND: [{ id: input.carrier_account_id, merchant_id: actor.merchantId }, scope] },
      select: { id: true },
    });
    if (!account) batchNotFound();
  }

  /**
   * D4: (carrier account, batch reference) of the account's latest STAGED carrier statement
   * revision that carries it. Called only after the batch lock (D5).
   */
  private async latestBatch(tx: Tx, merchantId: string, input: AllocationInput): Promise<BatchRow> {
    const [batch] = await tx.$queryRaw<BatchRow[]>`
      SELECT i.id::text AS carrier_statement_import_id,
             (SUM(l.cod_vnd) - SUM(l.fee_total_vnd))::bigint AS net_vnd
      FROM carrier_statement_imports i
      JOIN carrier_statement_import_lines l ON l.import_id = i.id AND l.merchant_id = i.merchant_id
      WHERE i.merchant_id = ${merchantId}::uuid
        AND i.carrier_account_id = ${input.carrier_account_id}::uuid
        AND i.status = 'STAGED'
        AND l.status <> 'ERROR'
        AND l.batch_ref = ${input.batch_ref}
      GROUP BY i.id, i.revision
      ORDER BY i.revision DESC
      LIMIT 1`;
    if (!batch) batchNotFound();
    return batch;
  }

  /** Read after both locks: READ COMMITTED sees every allocation committed while we waited. */
  private async totals(
    tx: Tx,
    merchantId: string,
    input: AllocationInput,
    lineAmount: bigint | null,
    batchNet: bigint | null
  ): Promise<AllocationTotals> {
    const [sums] = await tx.$queryRaw<Array<{ line: bigint; batch: bigint }>>`
      SELECT
        COALESCE(SUM(amount_vnd) FILTER (WHERE bank_line_id = ${input.bank_line_id}::uuid), 0)::bigint AS line,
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
