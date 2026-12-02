import { randomUUID } from 'node:crypto';
import { OutboxStatusEnum, Prisma } from '@prisma/client';
import {
  NOTIFICATION_EVENT,
  NotificationEventType,
  buildNotificationOutboxKey,
  buildNotificationResolutionOutboxKey,
  validateNotificationEnvelope,
  type NotificationOutboxEnvelope,
} from '@shipde/contracts';
import type { PrismaService } from '../prisma/prisma.service';
import { callStats } from './call-stats';
import { HEALTH_POLICY, NO_CALLS, evaluate, type HealthStatus } from './health-policy';

const EVENT = NotificationEventType.EVT_COM_09_04;
/** Bounds one sweep; accounts beyond it are reached on a later tick (random order, D9). */
export const SWEEP_ACCOUNT_LIMIT = 500;
/** Only proof of answering calls ends an outage; STALE and UNKNOWN keep it open (D9). */
const RECOVERED = new Set<HealthStatus | undefined>(['HEALTHY', 'DEGRADED']);

/**
 * One outage per DOWN period: open on DOWN without an incident; resolve on proven recovery, which
 * needs a call answered after the incident opened. A success from before the outage proves
 * nothing once the failures age out of the window (D8).
 */
export function outageAction(
  status: HealthStatus | undefined,
  openedAt: Date | null,
  lastSuccessAt: Date | null
) {
  if (!openedAt) return status === 'DOWN' ? 'OPEN' : null;
  const answered = lastSuccessAt !== null && lastSuccessAt > openedAt;
  return answered && RECOVERED.has(status) ? 'RESOLVE' : null;
}

type Pair = { merchant_id: string; account_id: string };
type Tx = Prisma.TransactionClient;

/**
 * Opens one incident when an account turns DOWN and resolves it when the account answers again,
 * each with its EVT-COM-09-04 outbox row in the same transaction (AC-07). Candidates are accounts
 * with a call in the window (never a future one, as in the health read) plus accounts with an open
 * incident, both limited to accounts with an environment (legacy ones are out of scope); each
 * tenant is reconciled alone. `merchants` narrows a run to given tenants (tests); the timer passes
 * none.
 */
export async function sweepOutages(
  db: PrismaService,
  { limit = SWEEP_ACCOUNT_LIMIT, merchants }: { limit?: number; merchants?: string[] } = {}
) {
  const only = merchants ? Prisma.sql`AND c.merchant_id = ANY(${merchants}::uuid[])` : Prisma.empty;
  const pairs = await db.$queryRaw<Pair[]>`
    SELECT c.merchant_id::text AS merchant_id, c.account_id::text AS account_id FROM (
      SELECT merchant_id, account_id FROM carrier_call_events
      WHERE occurred_at > now() - make_interval(mins => ${HEALTH_POLICY.windowMinutes}::int)
        AND occurred_at <= now()
      UNION
      SELECT merchant_id, account_id FROM carrier_outage_incidents WHERE resolved_at IS NULL
    ) c
    JOIN carrier_accounts a ON a.id = c.account_id AND a.merchant_id = c.merchant_id
    WHERE a.environment IS NOT NULL ${only}
    ORDER BY random()
    LIMIT ${limit}`;
  const byMerchant = new Map<string, string[]>();
  for (const p of pairs)
    byMerchant.set(p.merchant_id, [...(byMerchant.get(p.merchant_id) ?? []), p.account_id]);
  const total = { opened: 0, resolved: 0, failed: 0 };
  for (const [merchant, ids] of byMerchant) {
    try {
      const r = await reconcileOutages(db, merchant, ids);
      total.opened += r.opened;
      total.resolved += r.resolved;
    } catch {
      // One tenant's failure must not hold back the others; it is retried on the next tick.
      total.failed += 1;
    }
  }
  return total;
}

/** Reconciles the incidents of some accounts of one tenant at one evaluation time. */
export function reconcileOutages(db: PrismaService, merchant: string, ids: string[]) {
  return db.$transaction(
    async (tx) => {
      // Serializes sweeps of one tenant, then evaluates at a clock read after the lock, so a
      // later holder never acts on an older verdict than the one before it.
      await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${'car07:' + merchant}, 0))`;
      const [{ at }] = await tx.$queryRaw<{ at: Date }[]>`SELECT clock_timestamp() AS at`;
      const stats = await callStats(tx, merchant, ids, at);
      const open = await tx.carrierOutageIncident.findMany({
        where: { merchant_id: merchant, account_id: { in: ids }, resolved_at: null },
        select: { id: true, account_id: true, opened_at: true },
      });
      const openBy = new Map(open.map((o) => [o.account_id, o]));
      const result = { opened: 0, resolved: 0 };
      for (const account of ids) {
        const s = stats.get(account) ?? NO_CALLS;
        const incident = openBy.get(account);
        const status = evaluate(s, at).status;
        const action = outageAction(status, incident?.opened_at ?? null, s.last_success_at);
        if (action === 'OPEN') result.opened += await openIncident(tx, merchant, account, at);
        if (action === 'RESOLVE' && incident) {
          result.resolved += await resolveIncident(tx, merchant, account, incident.id, at);
        }
      }
      return result;
    },
    { isolationLevel: 'ReadCommitted' }
  );
}

async function openIncident(tx: Tx, merchant: string, account: string, at: Date) {
  const id = randomUUID();
  // The partial unique index admits one open incident per account; a lost race inserts nothing.
  const inserted = await tx.$executeRaw`
    INSERT INTO carrier_outage_incidents (id, merchant_id, account_id, opened_at)
    VALUES (${id}::uuid, ${merchant}::uuid, ${account}::uuid, ${at})
    ON CONFLICT (merchant_id, account_id) WHERE resolved_at IS NULL DO NOTHING`;
  if (inserted !== 1) return 0;
  await emit(tx, merchant, account, id, at, false);
  return 1;
}

async function resolveIncident(tx: Tx, merchant: string, account: string, id: string, at: Date) {
  // The worker handles rows independently, so a resolution processed before a retried opening
  // would leave the late opening ACTIVE for a closed incident. Resolve only once the opening row
  // is no longer waiting for dispatch (published, failed for good or cleaned up); until then the
  // incident stays open and a later tick resolves it.
  const waiting = await tx.outboxEvent.count({
    where: {
      idempotency_key: openingKey(merchant, id),
      status: { in: [OutboxStatusEnum.PENDING, OutboxStatusEnum.PROCESSING] },
    },
  });
  if (waiting) return 0;
  const claimed = await tx.carrierOutageIncident.updateMany({
    where: { id, merchant_id: merchant, resolved_at: null },
    data: { resolved_at: at },
  });
  if (claimed.count !== 1) return 0;
  await emit(tx, merchant, account, id, at, true);
  return 1;
}

/** FEAT-COM-09 D6 envelope: the incident id is the group key, so a new outage is a new notice. */
async function emit(
  tx: Tx,
  merchant: string,
  account: string,
  incident: string,
  at: Date,
  resolve: boolean
) {
  const envelope: NotificationOutboxEnvelope = {
    schema_version: 1,
    event: EVENT,
    occurred_at: at.toISOString(),
    merchant_id: merchant,
    is_resolution: resolve,
    ...(resolve ? { target_group_key: incident, resolution_id: incident } : {}),
    source: {
      type: 'carrier_outage_incident',
      id: incident,
      branch_id: null,
      warehouse_id: null,
      carrier_account_id: account,
    },
    // D8: DOWN is an error-rate verdict, so the kind is outage; timeouts are counted inside it.
    payload: { carrier_account_id: account, incident_id: incident, failure_kind: 'outage' },
  };
  const check = validateNotificationEnvelope(envelope);
  if (!check.valid || !check.sourceFingerprint) throw new Error('Invalid EVT-COM-09-04 envelope');
  const idempotency_key = resolve
    ? buildNotificationResolutionOutboxKey({
        merchantId: merchant,
        eventType: EVENT,
        targetGroupKey: incident,
        resolutionId: incident,
      })
    : openingKey(merchant, check.sourceFingerprint);
  await tx.outboxEvent.create({
    data: {
      event_type: NOTIFICATION_EVENT,
      payload: envelope as unknown as Prisma.InputJsonValue,
      correlation_id: randomUUID(),
      idempotency_key,
      status: OutboxStatusEnum.PENDING,
    },
  });
}

/** The opening row key; the EVT-COM-09-04 source fingerprint is the incident id. */
function openingKey(merchant: string, incident: string) {
  return buildNotificationOutboxKey({
    merchantId: merchant,
    eventType: EVENT,
    sourceFingerprint: incident,
  });
}
