import { Prisma } from '@prisma/client';
import type { CarrierCodeEnum, ShipmentStatusEnum } from '@prisma/client';
import type { PrismaService } from '../prisma/prisma.service';
import { POLL_LIMITS, POLLABLE } from './poll-policy';

/** Schedule-table access of the tracking poller (FEAT-TRK-02). */
type Claimed = { shipment_id: string; consecutive_failures: number; last_unmapped: number };
export type PollShipment = {
  id: string;
  merchant_id: string;
  carrier_account_id: string;
  carrier_code: CarrierCodeEnum;
  tracking_code: string;
  current_status: ShipmentStatusEnum;
  failures: number;
  /** Unmapped scans in the last answer; while any remain the shipment keeps being polled (D6). */
  unmapped: number;
};

/**
 * Which shipments a run may seed and claim, on `s` (shipments): carriers the source polls, the
 * optional shop, accounts this process is not already polling (D5) and only shipments whose
 * carrier account belongs to the same shop and carrier (D8). The foreign key checks the account
 * id alone, so a shipment pointing at another shop's account is never dispatched.
 */
export function pollFilter(
  carriers: readonly CarrierCodeEnum[],
  merchantId: string | undefined,
  busyAccounts: readonly string[]
): Prisma.Sql {
  const shop = merchantId ? Prisma.sql` AND s.merchant_id = ${merchantId}::uuid` : Prisma.empty;
  const idle = busyAccounts.length
    ? Prisma.sql` AND s.carrier_account_id::text NOT IN (${Prisma.join(busyAccounts)})`
    : Prisma.empty;
  return Prisma.sql`s.carrier_code::text IN (${Prisma.join(carriers)})${shop}${idle}
    AND EXISTS (SELECT 1 FROM carrier_accounts a WHERE a.id = s.carrier_account_id
      AND a.merchant_id = s.merchant_id AND a.carrier_code = s.carrier_code)`;
}

/** D1 backfill: every pollable shipment without a schedule gets one, due at once. */
export function seedSchedules(db: PrismaService, filter: Prisma.Sql, size: number) {
  return db.$executeRaw`
    INSERT INTO tracking_poll_states (shipment_id, next_poll_at)
    SELECT s.id, now() FROM shipments s
    WHERE ${filter} AND s.current_status::text IN (${Prisma.join(POLLABLE)})
      AND NOT EXISTS (SELECT 1 FROM tracking_poll_states p WHERE p.shipment_id = s.id)
    ORDER BY s.created_at, s.id
    LIMIT ${size}
    ON CONFLICT (shipment_id) DO NOTHING`;
}

/**
 * One READ COMMITTED statement: due rows are locked with SKIP LOCKED, leased and stamped with
 * this run's token. The outer WHERE re-checks the due time on the locked row version. The bounds
 * come from deployment configuration (D15 keeps its fixed batch); the lease is fixed.
 */
export function claimDue(
  db: PrismaService,
  filter: Prisma.Sql,
  runId: string,
  size: number
): Promise<Claimed[]> {
  return db.$queryRaw<Claimed[]>`
    WITH due AS (
      SELECT p.shipment_id FROM tracking_poll_states p JOIN shipments s ON s.id = p.shipment_id
      WHERE p.next_poll_at <= now() AND ${filter}
      ORDER BY p.next_poll_at, p.shipment_id
      LIMIT ${size}
      FOR UPDATE OF p SKIP LOCKED
    )
    UPDATE tracking_poll_states AS t
    SET next_poll_at = now() + ${POLL_LIMITS.leaseMs}::int * interval '1 millisecond',
      claim_token = ${runId}::uuid
    FROM due
    WHERE t.shipment_id = due.shipment_id AND t.next_poll_at <= now()
    RETURNING t.shipment_id::text AS shipment_id, t.consecutive_failures AS consecutive_failures,
      t.last_unmapped AS last_unmapped`;
}

export async function countDue(db: PrismaService, filter: Prisma.Sql) {
  const [row] = await db.$queryRaw<{ due: bigint }[]>`
    SELECT count(*) AS due FROM shipments s LEFT JOIN tracking_poll_states p ON s.id = p.shipment_id
    WHERE ${filter} AND (p.next_poll_at <= now() OR
      (p.shipment_id IS NULL AND s.current_status::text IN (${Prisma.join(POLLABLE)})))`;
  return Number(row.due);
}

/** Yield only unstarted claims still owned by this run, preserving D6 outcome and history. */
export async function yieldClaims(db: PrismaService, ids: string[], runId: string) {
  if (ids.length === 0) return;
  await db.$executeRaw`
    UPDATE tracking_poll_states SET claim_token = NULL, next_poll_at = now()
    WHERE claim_token = ${runId}::uuid AND shipment_id IN (${Prisma.join(ids.map((id) => Prisma.sql`${id}::uuid`))})`;
}

/** The claimed shipments, re-checked for account ownership after the claim (D8). */
export async function claimedShipments(
  db: PrismaService,
  claimed: Claimed[]
): Promise<PollShipment[]> {
  if (claimed.length === 0) return [];
  const byId = new Map(claimed.map((row) => [row.shipment_id, row]));
  const rows = await db.shipment.findMany({
    where: { id: { in: [...byId.keys()] } },
    select: {
      id: true,
      merchant_id: true,
      carrier_account_id: true,
      carrier_code: true,
      tracking_code: true,
      current_status: true,
      carrier_account: { select: { merchant_id: true, carrier_code: true } },
    },
    orderBy: { id: 'asc' },
  });
  return rows
    .filter(
      (row) =>
        row.carrier_account.merchant_id === row.merchant_id &&
        row.carrier_account.carrier_code === row.carrier_code
    )
    .map(({ carrier_account: _account, ...row }) => ({
      ...row,
      failures: byId.get(row.id)?.consecutive_failures ?? 0,
      unmapped: byId.get(row.id)?.last_unmapped ?? 0,
    }));
}

/** D15: a shipment polled this recently is not pulled forward again by a reconciliation. */
export const EXPEDITE_COOLDOWN_MS = 5 * 60_000;

/**
 * D15: make one shop's waiting shipments due now. Only rows whose last answer succeeded (or that
 * were never polled), with no lease and not polled within the cooldown, so a reconciliation never
 * bypasses a failure backoff, a circuit deferral or a FINAL/SKIPPED row. PostgreSQL re-checks the
 * condition on a row a concurrent save locked, so a row that save just polled is left alone.
 */
export function expediteShop(db: Prisma.TransactionClient, merchantId: string): Promise<number> {
  return db.$executeRaw`
    UPDATE tracking_poll_states AS t SET next_poll_at = now()
    FROM shipments s
    WHERE s.id = t.shipment_id AND s.merchant_id = ${merchantId}::uuid
      AND (t.last_outcome IS NULL OR t.last_outcome = 'SUCCEEDED')
      AND t.claim_token IS NULL AND t.next_poll_at > now()
      AND (t.last_polled_at IS NULL
        OR t.last_polled_at <= now() - ${EXPEDITE_COOLDOWN_MS}::int * interval '1 millisecond')`;
}
