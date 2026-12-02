import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { CarrierHealth } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { accountScope, loadGrants } from '../carrier-accounts/carrier-account-scope';
import { PrismaService } from '../prisma/prisma.service';
import { RbacService } from '../rbac/rbac.service';
import type { ActorContext } from '../rbac/rbac.dto';
import {
  FAILURE_OUTCOMES,
  HEALTH_POLICY,
  NO_CALLS,
  evaluate,
  type CallStats,
} from './health-policy';

type Page = { page: number; page_size: number };
type StatsRow = CallStats & { account_id: string };

const MINUTE = 60000;

/** Read-only connector health for the accounts the caller may list (FEAT-CAR-07 A1). */
@Injectable()
export class CarrierHealthService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  async list(actor: ActorContext, page: Page) {
    try {
      // One snapshot: grants, accounts, events and the evaluation clock agree with each other.
      return await this.db.$transaction((tx) => this.inScope(tx, actor, page), {
        isolationLevel: 'RepeatableRead',
      });
    } catch (err) {
      if (err instanceof CanonicalApiException) throw err;
      throw new CanonicalApiException(
        503,
        'SERVICE_UNAVAILABLE',
        'Chưa tải được tình trạng kết nối',
        true
      );
    }
  }

  private async inScope(tx: Prisma.TransactionClient, actor: ActorContext, page: Page) {
    const permissions = new Set(await this.rbac.getActorPermissions(actor, tx));
    // D4: the same audience and row filter as the carrier account list (CAR-02 D2).
    const grants = await loadGrants(tx, actor, permissions);
    const accounts = await tx.carrierAccount.findMany({
      where: {
        AND: [{ merchant_id: actor.merchantId, environment: { not: null } }, accountScope(grants)],
      },
      select: { id: true, carrier_code: true, label: true, environment: true },
      orderBy: [{ created_at: 'asc' }, { id: 'asc' }],
      skip: (page.page - 1) * page.page_size,
      take: page.page_size,
    });
    const [{ now }] = await tx.$queryRaw<{ now: Date }[]>`SELECT now() AS now`;
    const ids = accounts.map((a) => a.id);
    const stats = ids.length ? await this.stats(tx, actor.merchantId as string, ids, now) : [];
    const byAccount = new Map(stats.map((s) => [s.account_id, s]));
    const items = accounts.map((a): CarrierHealth => ({
      carrier_account_id: a.id,
      carrier_code: a.carrier_code,
      alias: a.label,
      // Non-null by the query; the database check constraint limits it to sandbox/production.
      environment: a.environment as CarrierHealth['environment'],
      ...evaluate(byAccount.get(a.id) ?? NO_CALLS, now),
    }));
    return { items, evaluated_at: now.toISOString() };
  }

  /** One bounded, tenant-qualified aggregate over the (merchant, account, time) index. */
  private stats(tx: Prisma.TransactionClient, merchant: string, ids: string[], now: Date) {
    const since = new Date(now.getTime() - HEALTH_POLICY.windowMinutes * MINUTE);
    const lookback = new Date(now.getTime() - HEALTH_POLICY.lookbackHours * 60 * MINUTE);
    const failed = [...FAILURE_OUTCOMES];
    return tx.$queryRaw<StatsRow[]>`
      SELECT account_id::text AS account_id,
        count(*) FILTER (WHERE occurred_at > ${since})::int AS calls,
        count(*) FILTER (WHERE occurred_at > ${since} AND outcome = ANY(${failed}))::int AS failures,
        percentile_disc(0.5) WITHIN GROUP (ORDER BY latency_ms)
          FILTER (WHERE occurred_at > ${since}) AS p50,
        percentile_disc(0.95) WITHIN GROUP (ORDER BY latency_ms)
          FILTER (WHERE occurred_at > ${since}) AS p95,
        max(occurred_at) FILTER (WHERE outcome = 'SUCCEEDED') AS last_success_at,
        max(occurred_at) FILTER (WHERE outcome = ANY(${failed})) AS last_failure_at,
        max(occurred_at) AS last_call_at
      FROM carrier_call_events
      WHERE merchant_id = ${merchant}::uuid
        AND account_id = ANY(${ids}::uuid[])
        AND occurred_at > ${lookback}
        AND occurred_at <= ${now}
      GROUP BY account_id`;
  }
}
