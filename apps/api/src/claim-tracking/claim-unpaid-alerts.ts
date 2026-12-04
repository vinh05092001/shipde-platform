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
import { agingTier, isAcceptedUnpaid } from './claim-tracking-aging';

const EVENT = NotificationEventType.EVT_COM_09_14;
/** D12: one pass handles at most this many claims to alert and this many alerts to resolve. */
export const ALERT_SWEEP_LIMIT = 200;
const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);

type Tx = Prisma.TransactionClient;
type Due = { merchant_id: string; claim_id: string };
type Open = { id: string; merchant_id: string; claim_id: string; aging_tier: number };
/** The claim facts read under the claim row lock. */
type Locked = {
  status: string;
  accepted_amount: bigint;
  recovered_amount: bigint;
  carrier_account_id: string;
  accepted_at: Date | null;
  now: Date;
};

/**
 * D12, one maintenance pass: emits the current aging tier of accepted-but-unpaid claims that have
 * no alert for it yet, then resolves open alerts of claims that are no longer accepted-but-unpaid.
 * Each claim is decided alone under its row lock; one failure never holds back the others.
 */
export async function sweepUnpaidAlerts(
  db: PrismaService,
  escalationHours: readonly number[],
  { limit = ALERT_SWEEP_LIMIT }: { limit?: number } = {}
) {
  const total = { emitted: 0, resolved: 0, failed: 0 };
  if (escalationHours.length === 0) return total;
  // The SQL tier counts the thresholds already passed, as the shared calculation does; it only
  // picks candidates, and the tier written is recomputed under the lock.
  const due = await db.$queryRaw<Due[]>`
    SELECT d.merchant_id, d.claim_id FROM (
      SELECT c.merchant_id::text AS merchant_id, c.id::text AS claim_id, c.id AS cid,
             (SELECT count(*)::int FROM unnest(${[...escalationHours]}::int[]) h
               WHERE r.recorded_at <= now() - make_interval(hours => h)) AS tier
      FROM claims c
      JOIN LATERAL (
        SELECT e.recorded_at, e.status_after FROM claim_tracking_events e
        WHERE e.merchant_id = c.merchant_id AND e.claim_id = c.id AND e.kind = 'CARRIER_RESPONSE'
        ORDER BY e.recorded_at DESC, e.id DESC LIMIT 1
      ) r ON r.status_after = 'ACCEPTED'
      WHERE c.status = 'ACCEPTED' AND c.recovered_amount < c.accepted_amount
    ) d
    WHERE d.tier > 0
      AND NOT EXISTS (SELECT 1 FROM claim_unpaid_alerts a WHERE a.claim_id = d.cid AND a.aging_tier = d.tier)
    ORDER BY d.merchant_id, d.claim_id
    LIMIT ${limit}`;
  for (const claim of due) {
    try {
      total.emitted += await db.$transaction((tx) => emitDue(tx, claim, escalationHours));
    } catch {
      total.failed += 1;
    }
  }
  const open = await db.$queryRaw<Open[]>`
    SELECT a.id::text AS id, a.merchant_id::text AS merchant_id, a.claim_id::text AS claim_id,
           a.aging_tier
    FROM claim_unpaid_alerts a
    JOIN claims c ON c.id = a.claim_id AND c.merchant_id = a.merchant_id
    WHERE a.resolved_at IS NULL
      AND NOT (c.status = 'ACCEPTED' AND c.recovered_amount < c.accepted_amount)
    ORDER BY a.merchant_id, a.id
    LIMIT ${limit}`;
  for (const alert of open) {
    try {
      total.resolved += await db.$transaction((tx) => resolveOpen(tx, alert));
    } catch {
      total.failed += 1;
    }
  }
  return total;
}

/** Emits the claim's current tier when it is still accepted-but-unpaid under the lock. */
export async function emitDue(tx: Tx, due: Due, escalationHours: readonly number[]) {
  const claim = await lockClaim(tx, due);
  if (!claim || !isAcceptedUnpaid(claim) || claim.accepted_at === null) return 0;
  const tier = agingTier(claim.accepted_at, claim.now, escalationHours);
  if (tier === null) return 0;
  // D13: an amount the payload cannot carry exactly fails this claim (counted, logged by class).
  if (claim.accepted_amount > MAX_SAFE) throw new RangeError('accepted amount');
  const inserted = await tx.$queryRaw<{ id: string }[]>`
    INSERT INTO claim_unpaid_alerts (id, merchant_id, claim_id, aging_tier, emitted_at)
    VALUES (${randomUUID()}::uuid, ${due.merchant_id}::uuid, ${due.claim_id}::uuid, ${tier}, ${claim.now})
    ON CONFLICT (claim_id, aging_tier) DO NOTHING
    RETURNING id::text AS id`;
  if (inserted.length !== 1) return 0;
  await emit(tx, due, claim, tier, Number(claim.accepted_amount), null);
  return 1;
}

/** Resolves one open alert when its claim is no longer accepted-but-unpaid under the lock. */
export async function resolveOpen(tx: Tx, alert: Open) {
  const claim = await lockClaim(tx, alert);
  if (!claim || isAcceptedUnpaid(claim)) return 0;
  const closed = await tx.$executeRaw`
    UPDATE claim_unpaid_alerts SET resolved_at = ${claim.now}
    WHERE id = ${alert.id}::uuid AND merchant_id = ${alert.merchant_id}::uuid AND resolved_at IS NULL`;
  if (closed !== 1) return 0;
  // A resolution's payload is not read (the group key decides), so an unsafe total is sent as 0.
  const amount = claim.accepted_amount > MAX_SAFE ? 0 : Number(claim.accepted_amount);
  await emit(tx, alert, claim, alert.aging_tier, amount, alert.id);
  return 1;
}

/** The claim, its shipment's carrier account and its latest acceptance, in the claim's own shop. */
async function lockClaim(tx: Tx, ref: Due): Promise<Locked | null> {
  const rows = await tx.$queryRaw<Locked[]>`
    SELECT c.status::text AS status, c.accepted_amount, c.recovered_amount,
           s.carrier_account_id::text AS carrier_account_id, now() AS now,
           (SELECT CASE WHEN e.status_after = 'ACCEPTED' THEN e.recorded_at END
             FROM claim_tracking_events e
             WHERE e.merchant_id = c.merchant_id AND e.claim_id = c.id
               AND e.kind = 'CARRIER_RESPONSE'
             ORDER BY e.recorded_at DESC, e.id DESC LIMIT 1) AS accepted_at
    FROM claims c
    JOIN shipments s ON s.id = c.shipment_id AND s.merchant_id = c.merchant_id
    WHERE c.id = ${ref.claim_id}::uuid AND c.merchant_id = ${ref.merchant_id}::uuid
    FOR UPDATE OF c`;
  return rows[0] ?? null;
}

/**
 * The FEAT-COM-09 D6 envelope: `claim_id:aging_tier` is the fingerprint and the group key. A
 * resolution (`resolutionId` set) targets that group and is keyed by the alert id.
 */
export function unpaidEnvelope(
  merchant: string,
  claimId: string,
  carrierAccountId: string,
  acceptedAmount: number,
  tier: number,
  at: Date,
  resolutionId: string | null
): NotificationOutboxEnvelope {
  const group = `${claimId}:${tier}`;
  return {
    schema_version: 1,
    event: EVENT,
    occurred_at: at.toISOString(),
    merchant_id: merchant,
    is_resolution: resolutionId !== null,
    ...(resolutionId !== null ? { target_group_key: group, resolution_id: resolutionId } : {}),
    source: {
      type: 'claim',
      id: claimId,
      branch_id: null,
      warehouse_id: null,
      carrier_account_id: carrierAccountId,
    },
    // BR-CAS-02: the carrier-accepted total, never netted against money received.
    payload: {
      claim_id: claimId,
      carrier_account_id: carrierAccountId,
      accepted_amount_vnd: acceptedAmount,
      aging_tier: tier,
    },
  };
}

async function emit(
  tx: Tx,
  ref: Due,
  claim: Locked,
  tier: number,
  amount: number,
  resolutionId: string | null
) {
  const envelope = unpaidEnvelope(
    ref.merchant_id,
    ref.claim_id,
    claim.carrier_account_id,
    amount,
    tier,
    claim.now,
    resolutionId
  );
  const check = validateNotificationEnvelope(envelope);
  if (!check.valid || !check.sourceFingerprint) throw new Error('Invalid EVT-COM-09-14 envelope');
  const idempotency_key =
    resolutionId === null
      ? buildNotificationOutboxKey({
          merchantId: ref.merchant_id,
          eventType: EVENT,
          sourceFingerprint: check.sourceFingerprint,
        })
      : buildNotificationResolutionOutboxKey({
          merchantId: ref.merchant_id,
          eventType: EVENT,
          targetGroupKey: `${ref.claim_id}:${tier}`,
          resolutionId,
        });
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
