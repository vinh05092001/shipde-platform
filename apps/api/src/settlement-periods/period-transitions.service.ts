import { Inject, Injectable } from '@nestjs/common';
import { Prisma, type AuditPeriod } from '@prisma/client';
import type { SettlementPeriod } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { PrismaService } from '../prisma/prisma.service';
import { RbacService } from '../rbac/rbac.service';
import { isUuid } from './period-input';
import { periodNotFound, type TransitionCommand } from './period-transition-input';
import {
  grantedAccounts,
  PERIOD_PERMISSION,
  toPeriod,
  type PeriodActor,
} from './settlement-periods.service';

/** D3: reopening is a finance approval, the checker grant claim policies also use. */
export const REOPEN_PERMISSION = 'reconciliation:approve_rate_policy';

const RULES = {
  CLOSE: {
    permission: PERIOD_PERMISSION,
    from: 'OPEN',
    to: 'CLOSED',
    audit: 'settlement_period.closed',
    conflict: ['PERIOD_CLOSED', 'Kỳ đối soát đã đóng'],
  },
  REOPEN: {
    permission: REOPEN_PERMISSION,
    from: 'CLOSED',
    to: 'OPEN',
    audit: 'settlement_period.reopened',
    conflict: ['PERIOD_NOT_CLOSED', 'Kỳ đối soát đang mở'],
  },
} as const;

const isUniqueViolation = (err: unknown) => (err as { code?: unknown } | null)?.code === 'P2002';

/** FEAT-BAT-03 A1: close a settlement period, and reopen a closed one with a reason. */
@Injectable()
export class PeriodTransitionsService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  /**
   * D5: two requests racing with one new key on different periods both pass the lookup; the loser
   * hits the (merchant, key) unique index, rolls back, and its single retry finds the winner's row.
   */
  async apply(actor: PeriodActor, cmd: TransitionCommand, correlationId: string) {
    try {
      return await this.once(actor, cmd, correlationId);
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      return this.once(actor, cmd, correlationId);
    }
  }

  /**
   * READ COMMITTED (D5): the grant is re-read under row locks; a period whose carrier account is
   * outside the actor's live account and warehouse grants is the same 404 as an unknown one
   * (FEAT-BAT-01 D6), checked before the key lookup so a replay cannot bypass it. Then the period row
   * is locked FOR NO KEY UPDATE, scoped by shop. Commands on one period therefore run one at a time, and every read
   * after the lock (the key lookup, the status) sees what the previous holder committed.
   */
  private once(actor: PeriodActor, cmd: TransitionCommand, correlationId: string) {
    const { merchantId, userId } = actor;
    const rule = RULES[cmd.action];
    return this.db.$transaction(
      async (tx): Promise<SettlementPeriod> => {
        const { permSet } = await this.rbac.lockAndAuthorizeActor(tx, actor, []);
        if (!permSet.has(rule.permission))
          throw new CanonicalApiException(403, 'FORBIDDEN', 'Bạn không có quyền với kỳ đối soát');
        const scope = await grantedAccounts(tx, actor);
        const visible = await tx.auditPeriod.findFirst({
          where: { id: cmd.periodId, merchant_id: merchantId, carrier_account: { is: scope } },
          select: { id: true },
        });
        if (!visible) throw periodNotFound();
        const locked = await tx.$queryRaw<{ id: string }[]>`
          SELECT id FROM audit_periods
          WHERE id = ${cmd.periodId}::uuid AND merchant_id = ${merchantId}::uuid
          FOR NO KEY UPDATE`;
        if (locked.length === 0) throw periodNotFound();
        const earlier = await tx.auditPeriodTransition.findUnique({
          where: {
            merchant_id_idempotency_key: { merchant_id: merchantId, idempotency_key: cmd.key },
          },
          select: { request_hash: true, result_snapshot: true },
        });
        if (earlier) {
          if (earlier.request_hash !== cmd.hash)
            throw new CanonicalApiException(
              409,
              'IDEMPOTENCY_CONFLICT',
              'Idempotency-Key đã được dùng cho yêu cầu khác',
              false
            );
          // Same key, same command: the stored answer, whatever the period's state is now.
          return earlier.result_snapshot as SettlementPeriod;
        }
        const where = { merchant_id_id: { merchant_id: merchantId, id: cmd.periodId } };
        const current = await tx.auditPeriod.findUniqueOrThrow({ where });
        if (current.status !== rule.from)
          throw new CanonicalApiException(409, rule.conflict[0], rule.conflict[1], false);
        const closing = cmd.action === 'CLOSE';
        const closedAt = closing ? await pinStatementVersions(tx, merchantId, cmd.periodId) : null;
        if (!closing) {
          await tx.$executeRaw`
            UPDATE settlement_batches SET closed_statement_import_id = NULL
            WHERE merchant_id = ${merchantId}::uuid AND period_id = ${cmd.periodId}::uuid
              AND closed_statement_import_id IS NOT NULL`;
        }
        const row: AuditPeriod = await tx.auditPeriod.update({
          where,
          data: {
            status: rule.to,
            closed_at: closedAt,
            closed_by: closing ? userId : null,
          },
        });
        const period = toPeriod(row);
        const transition = await tx.auditPeriodTransition.create({
          data: {
            merchant_id: merchantId,
            audit_period_id: row.id,
            action: cmd.action,
            reason_code: cmd.reason_code,
            note: cmd.note,
            idempotency_key: cmd.key,
            request_hash: cmd.hash,
            result_snapshot: period,
            actor_id: userId,
          },
          select: { id: true },
        });
        // D6: structured fields only; the reopen note stays in the transition row, and the
        // correlation ID is kept only when it is a UUID.
        const correlation = isUuid(correlationId) ? correlationId : null;
        await tx.auditLog.create({
          data: {
            merchant_id: merchantId,
            user_id: userId,
            actor: userId,
            action: rule.audit,
            entity_type: 'settlement_period',
            entity_id: row.id,
            old_value: { status: current.status },
            new_value: {
              correlation_id: correlation,
              transition_id: transition.id,
              status: row.status,
              reason_code: cmd.reason_code,
            },
            reason: correlation ? `correlation_id:${correlation}` : null,
          },
        });
        return period;
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted }
    );
  }
}

/** Called under the period lock. Pick all versions from one statement snapshot, not by import time. */
async function pinStatementVersions(
  tx: Prisma.TransactionClient,
  merchantId: string,
  periodId: string
) {
  const [row] = await tx.$queryRaw<{ closed_at: Date }[]>`
    WITH pinned AS (
      UPDATE settlement_batches b
      SET closed_statement_import_id = (
        SELECT i.id FROM carrier_statement_imports i
        WHERE i.merchant_id = b.merchant_id AND i.carrier_account_id = b.carrier_account_id
          AND i.status = 'STAGED'
          AND EXISTS (
            SELECT 1 FROM carrier_statement_import_lines l
            WHERE l.import_id = i.id AND l.merchant_id = i.merchant_id
              AND l.batch_ref = b.external_batch_ref AND l.status <> 'ERROR')
        ORDER BY i.revision DESC
        LIMIT 1)
      WHERE b.merchant_id = ${merchantId}::uuid AND b.period_id = ${periodId}::uuid
    )
    SELECT statement_timestamp() AS closed_at`;
  return row.closed_at;
}
