import { Prisma } from '@prisma/client';
import {
  MAX_BATCH_WAIT_DAYS,
  MAX_ELIGIBILITY_DAYS,
} from '../missing-statements/settlement-milestones';
import {
  type ApprovedPolicyRow,
  predictEffectiveMilestones,
} from '../settlement-policies/effective-settlement-policy';

type Scope = { merchant_id: string; carrier_account_id: string };
type DeliveryEvent = { id: string; occurred_at: string };
type Shipment = {
  id: string;
  cod_amount: bigint;
  delivered_at: Date | null;
  deliveries: DeliveryEvent[];
};
type Member = Prisma.SettlementCutoffMemberCreateManyInput;
type Candidate = Omit<Member, 'cutoff' | 'delivery_status_event_id'> & {
  cutoff: Date;
  deliveryEventId: string | null;
};
type Status = { position: number; delivered: boolean | null; event_id: string | null };

export const COHORT_PAGE_SIZE = 500;
const MAX_LOOKBACK_MS = (MAX_ELIGIBILITY_DAYS + MAX_BATCH_WAIT_DAYS) * 86_400_000;

function shipmentPage(
  tx: Prisma.TransactionClient,
  scope: Scope,
  earliest: Date,
  latest: Date,
  after: string | null
) {
  const cursor = after ? Prisma.sql`AND s.id > ${after}::uuid` : Prisma.empty;
  // Keep the recorded delivery time when available. Polling can leave it unset, so collect
  // canonical deliveries that can still contribute to any cutoff in the chain.
  return tx.$queryRaw<Shipment[]>`
    SELECT s.id, s.cod_amount, s.delivered_at, COALESCE(e.deliveries, '[]'::jsonb) AS deliveries
    FROM shipments s
    LEFT JOIN LATERAL (
      SELECT jsonb_agg(jsonb_build_object('id', id, 'occurred_at', occurred_at)) AS deliveries
      FROM shipment_events
      WHERE shipment_id = s.id AND normalized_status = 'DELIVERED'
        AND occurred_at >= ${earliest} AND occurred_at < ${latest}
    ) e ON s.delivered_at IS NULL
    WHERE s.merchant_id = ${scope.merchant_id}::uuid
      AND s.carrier_account_id = ${scope.carrier_account_id}::uuid
      AND (s.delivered_at >= ${earliest} AND s.delivered_at < ${latest}
        OR e.deliveries IS NOT NULL
        OR (s.delivered_at IS NULL AND s.current_status = 'DELIVERED'
          AND NOT EXISTS (SELECT 1 FROM shipment_events WHERE shipment_id = s.id)))
      AND NOT EXISTS (
        SELECT 1 FROM settlement_cutoff_members m
        WHERE m.merchant_id = s.merchant_id AND m.carrier_account_id = s.carrier_account_id
          AND m.shipment_id = s.id
      )
      ${cursor}
    ORDER BY s.id LIMIT ${COHORT_PAGE_SIZE}`;
}

function statusAtCutoffs(tx: Prisma.TransactionClient, scope: Scope, candidates: Candidate[]) {
  const keys = candidates.map(
    ({ shipment_id, cutoff }, position) =>
      Prisma.sql`(${position}::int, ${shipment_id}::uuid, ${cutoff}::timestamptz)`
  );
  // Keep the same tie order as tracking-view.EVENT_ORDER. A recorded delivery with a later
  // canonical event establishes delivery before that event. An undated status change does not.
  return tx.$queryRaw<Status[]>`
    SELECT b.position, e.id AS event_id,
      CASE WHEN e.id IS NOT NULL THEN e.normalized_status = 'DELIVERED'
        WHEN s.current_status = 'DELIVERED' OR EXISTS (
          SELECT 1 FROM shipment_events future
          WHERE future.shipment_id = s.id AND future.occurred_at > b.cutoff
        ) THEN TRUE
      END AS delivered
    FROM (VALUES ${Prisma.join(keys)}) AS b(position, shipment_id, cutoff)
    JOIN shipments s ON s.id = b.shipment_id AND s.merchant_id = ${scope.merchant_id}::uuid
      AND s.carrier_account_id = ${scope.carrier_account_id}::uuid
    LEFT JOIN LATERAL (
      SELECT id, normalized_status FROM shipment_events
      WHERE shipment_id = s.id AND occurred_at <= b.cutoff
      ORDER BY occurred_at DESC, received_at DESC, id DESC LIMIT 1
    ) e ON TRUE`;
}

async function endedBeforeFirst(
  tx: Prisma.TransactionClient,
  scope: Scope,
  shipmentId: string,
  deliveredAt: Date,
  first: Date
) {
  if (deliveredAt >= first) return false;
  const [status] = await tx.$queryRaw<{ ended: boolean | null }[]>`
    SELECT e.occurred_at >= ${deliveredAt}
      AND e.normalized_status IN ('RETURNED', 'CANCELLED') AS ended
    FROM shipment_events e JOIN shipments s ON s.id = e.shipment_id
    WHERE s.id = ${shipmentId}::uuid AND s.merchant_id = ${scope.merchant_id}::uuid
      AND s.carrier_account_id = ${scope.carrier_account_id}::uuid AND e.occurred_at < ${first}
    ORDER BY e.occurred_at DESC, e.received_at DESC, e.id DESC LIMIT 1`;
  return status?.ended === true;
}

async function scanMembership(
  tx: Prisma.TransactionClient,
  scope: Scope,
  policies: readonly ApprovedPolicyRow[],
  window: MembershipWindow,
  checkClosed = false
) {
  const { first, previous, scheduled, now } = window;
  const earliest = new Date(first.getTime() - MAX_LOOKBACK_MS);
  const latest = new Date(Math.min(scheduled.getTime(), now.getTime()));
  let cutoff = scheduled;
  let late: Date | null = null;
  const members = new Map<string, Member>();
  let cursor: string | null = null;
  for (;;) {
    const rows = await shipmentPage(tx, scope, earliest, latest, cursor);
    const candidates: Candidate[] = [];
    for (const row of rows) {
      const deliveries = row.delivered_at
        ? [{ id: null, occurred_at: row.delivered_at }]
        : row.deliveries;
      if (!deliveries.length) return null;
      for (const delivery of deliveries) {
        const delivered_at = new Date(delivery.occurred_at);
        const { prediction, policy_version_id } = predictEffectiveMilestones(
          policies,
          scope.carrier_account_id,
          delivered_at
        );
        if (!prediction.ok || !policy_version_id) {
          if (await endedBeforeFirst(tx, scope, row.id, delivered_at, first)) continue;
          return null;
        }
        const b = new Date(prediction.milestones.b);
        if (b < first || b > latest) continue;
        candidates.push({
          ...scope,
          shipment_id: row.id,
          cutoff: b,
          delivered_at,
          policy_version_id,
          eligible_at: new Date(prediction.milestones.a),
          transfer_due_at: new Date(prediction.milestones.c),
          expected_cod_vnd: row.cod_amount,
          deliveryEventId: delivery.id,
        });
      }
    }
    for (let start = 0; start < candidates.length; start += COHORT_PAGE_SIZE) {
      const page = candidates.slice(start, start + COHORT_PAGE_SIZE);
      const statuses = await statusAtCutoffs(tx, scope, page);
      for (const status of statuses) {
        const { deliveryEventId, ...member } = page[status.position];
        if (status.delivered === null) return null;
        // With no recorded timestamp, the delivery event must still be canonical at its B.
        if (!status.delivered || (deliveryEventId && deliveryEventId !== status.event_id)) continue;
        // A late member of an already locked cutoff requires reconciliation.
        if (previous && member.cutoff <= previous) {
          if (!checkClosed) return null;
          if (!late || member.cutoff < late) late = member.cutoff;
          continue;
        }
        if (member.cutoff > cutoff) continue;
        // A delivery-day policy can prove a close before the next calendar close.
        if (member.cutoff < cutoff) {
          cutoff = member.cutoff;
          members.clear();
        }
        members.set(member.shipment_id, { ...member, delivery_status_event_id: status.event_id });
      }
    }
    if (rows.length < COHORT_PAGE_SIZE)
      return cutoff <= now ? { cutoff, members: [...members.values()], late } : null;
    cursor = rows.at(-1)!.id;
  }
}

type MembershipWindow = { first: Date; previous: Date | null; scheduled: Date; now: Date };

export function completeMembership(
  tx: Prisma.TransactionClient,
  scope: Scope,
  policies: readonly ApprovedPolicyRow[],
  window: MembershipWindow
) {
  return scanMembership(tx, scope, policies, window);
}

/** Find deliveries absent from the frozen chain, using the effective policy at their delivery. */
export async function findLateCutoff(
  tx: Prisma.TransactionClient,
  scope: Scope,
  policies: readonly ApprovedPolicyRow[],
  first: Date,
  through: Date
): Promise<Date | null> {
  const end = new Date(through.getTime() + 1);
  const scan = await scanMembership(
    tx,
    scope,
    policies,
    { first, previous: through, scheduled: end, now: end },
    true
  );
  // Missing or ambiguous facts could affect the first cutoff. Keep the chain on hold.
  return scan ? scan.late : first;
}
