import { Inject, Injectable } from '@nestjs/common';
import { CanonicalApiException } from '../auth/auth.service';
import { sessionInvalid } from '../admin-jobs/admin-jobs.service';
import { usageQuery } from '../billing/usage-ledger';
import { PrismaService } from '../prisma/prisma.service';
import { runAsMoneyOperator } from '../prisma/tenant-context';
import { isUserActiveStatus } from '../rbac/rbac.service';
import { inactivityThreshold } from '../session/session.service';
import { type Group, usagePreview } from './preview';

export type FinanceActor = { userId?: string; sessionId?: string; sessionTokenHash?: string };
@Injectable()
export class AdminFinanceService {
  constructor(@Inject(PrismaService) private readonly db: PrismaService) {}
  async read(
    actor: FinanceActor,
    query: Record<string, unknown>,
    scopeOverride: boolean,
    id: string
  ) {
    return runAsMoneyOperator(() =>
      this.db.$transaction(
        async (tx) => {
          if (!actor.userId || !actor.sessionId || !actor.sessionTokenHash) throw sessionInvalid();
          // Bound the cross-shop aggregate: a slow plan answers 503 instead of holding the pool.
          await tx.$executeRaw`SET LOCAL statement_timeout = '5s'`;
          const [{ observed }] = await tx.$queryRaw<
            { observed: Date }[]
          >`SELECT transaction_timestamp() AS observed`;
          const session = await tx.deviceSession.findFirst({
            where: {
              id: actor.sessionId,
              user_id: actor.userId,
              session_token_hash: actor.sessionTokenHash,
              status: 'ACTIVE',
              is_revoked: false,
              auth_assurance: 'MFA',
              mfa_verified_at: { not: null },
              expires_at: { gt: observed },
              last_active_at: { gt: inactivityThreshold(observed) },
            },
            select: {
              merchant_id: true,
              user: { select: { merchant_id: true, role: true, status: true } },
            },
          });
          if (!session) throw sessionInvalid();
          if (
            session.merchant_id !== null ||
            session.user.merchant_id !== null ||
            session.user.role !== 'PLATFORM_ADMIN' ||
            !isUserActiveStatus(session.user.status)
          )
            throw new CanonicalApiException(403, 'FORBIDDEN', 'Chưa có quyền xem tài chính');
          if (Object.keys(query).some((k) => k !== 'period') || scopeOverride)
            throw new CanonicalApiException(400, 'VALIDATION_ERROR', 'Bộ lọc không hợp lệ');
          const q = usageQuery(query);
          const from = q.from.toISOString();
          const to = q.to.toISOString();
          const groups = await tx.$queryRaw<Group[]>`
        WITH shops AS (SELECT id FROM merchants WHERE lower(status)='active'),
        lines AS (
          SELECT 'CHARGE' AS kind,e.id,e.merchant_id,e.recorded_at FROM billable_events e
          JOIN shops s ON s.id=e.merchant_id WHERE e.recorded_at >= ${from}::timestamptz AND e.recorded_at < ${to}::timestamptz
          UNION ALL
          SELECT a.kind,e.id,e.merchant_id,e.recorded_at FROM billing_adjustments a JOIN shops s ON s.id=a.merchant_id
          JOIN billable_events e ON e.merchant_id=s.id AND e.id=a.billable_event_id
          WHERE a.created_at >= ${from}::timestamptz AND a.created_at < ${to}::timestamptz
        ), prices AS MATERIALIZED (
          SELECT original.*,p.unit_price_vnd FROM (SELECT DISTINCT merchant_id,id,recorded_at FROM lines) original
          LEFT JOIN LATERAL (SELECT unit_price_vnd FROM billing_price_versions v WHERE v.merchant_id=original.merchant_id
            AND v.effective_from<=original.recorded_at ORDER BY effective_from DESC LIMIT 1) p ON true
        )
        SELECT kind,count(*) AS lines,count(unit_price_vnd) AS priced,coalesce(sum(unit_price_vnd),0)::bigint AS amount
        FROM lines JOIN prices USING(merchant_id,id) GROUP BY kind`;
          const result = usagePreview(q, observed, groups);
          await tx.auditLog.create({
            data: {
              user_id: actor.userId,
              entity_type: 'PLATFORM_USAGE',
              entity_id: id,
              action: 'ADMIN_FINANCE_USAGE_READ',
              new_value: { period: q.period, outcome: 'SUCCESS', correlation_id: id },
            },
          });
          return result;
        },
        { isolationLevel: 'RepeatableRead' }
      )
    );
  }
}
