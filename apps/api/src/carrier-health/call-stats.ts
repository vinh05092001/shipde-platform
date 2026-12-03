import type { Prisma } from '@prisma/client';
import {
  FAILURE_OUTCOMES,
  HEALTH_POLICY,
  NO_CALLS,
  evaluate,
  type CallStats,
  type HealthStatus,
} from './health-policy';

type StatsRow = CallStats & { account_id: string };

const MINUTE = 60000;

/** The transaction clock: every read in one snapshot evaluates health at the same instant. */
export async function dbNow(tx: Prisma.TransactionClient): Promise<Date> {
  const [{ now }] = await tx.$queryRaw<{ now: Date }[]>`SELECT now() AS now`;
  return now;
}

/** One bounded, tenant-qualified aggregate over the (merchant, account, time) index. */
export async function callStats(
  tx: Prisma.TransactionClient,
  merchant: string,
  ids: string[],
  now: Date
): Promise<Map<string, CallStats>> {
  if (!ids.length) return new Map();
  const since = new Date(now.getTime() - HEALTH_POLICY.windowMinutes * MINUTE);
  const lookback = lookbackStart(now);
  const failed = [...FAILURE_OUTCOMES];
  const rows = await tx.$queryRaw<StatsRow[]>`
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
  return new Map(rows.map(({ account_id, ...s }) => [account_id, s]));
}

/** Events at or before this instant are outside every health read and may be deleted (AC-08). */
export function lookbackStart(now: Date): Date {
  return new Date(now.getTime() - HEALTH_POLICY.lookbackHours * 60 * MINUTE);
}

/**
 * Status per account id, as the health view computes it (AC-06): at the transaction clock unless
 * the caller passes its own evaluation time.
 */
export async function accountStatuses(
  tx: Prisma.TransactionClient,
  merchant: string,
  ids: string[],
  at?: Date
): Promise<Map<string, HealthStatus>> {
  if (!ids.length) return new Map();
  const now = at ?? (await dbNow(tx));
  const stats = await callStats(tx, merchant, ids, now);
  return new Map(ids.map((id) => [id, evaluate(stats.get(id) ?? NO_CALLS, now).status]));
}
