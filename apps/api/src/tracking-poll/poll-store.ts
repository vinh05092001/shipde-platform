import { Prisma } from '@prisma/client';
import type { CarrierCodeEnum, ShipmentStatusEnum } from '@prisma/client';
import type { PrismaService } from '../prisma/prisma.service';
import { POLLABLE, type PollLimits } from './poll-policy';

/** Schedule-table access of the tracking poller (FEAT-TRK-02). `filter` is built on `s` (shipments). */
type Claimed = { shipment_id: string; consecutive_failures: number };
export type PollShipment = {
  id: string;
  merchant_id: string;
  carrier_account_id: string;
  carrier_code: CarrierCodeEnum;
  tracking_code: string;
  current_status: ShipmentStatusEnum;
  failures: number;
};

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
 * this run's token. The outer WHERE re-checks the due time on the locked row version.
 */
export function claimDue(
  db: PrismaService,
  filter: Prisma.Sql,
  runId: string,
  limits: PollLimits
): Promise<Claimed[]> {
  return db.$queryRaw<Claimed[]>`
    WITH due AS (
      SELECT p.shipment_id FROM tracking_poll_states p JOIN shipments s ON s.id = p.shipment_id
      WHERE p.next_poll_at <= now() AND ${filter}
      ORDER BY p.next_poll_at, p.shipment_id
      LIMIT ${limits.batchSize}
      FOR UPDATE OF p SKIP LOCKED
    )
    UPDATE tracking_poll_states AS t
    SET next_poll_at = now() + ${limits.leaseMs}::int * interval '1 millisecond',
      claim_token = ${runId}::uuid
    FROM due
    WHERE t.shipment_id = due.shipment_id AND t.next_poll_at <= now()
    RETURNING t.shipment_id::text AS shipment_id, t.consecutive_failures AS consecutive_failures`;
}

export async function claimedShipments(
  db: PrismaService,
  claimed: Claimed[]
): Promise<PollShipment[]> {
  if (claimed.length === 0) return [];
  const failures = new Map(claimed.map((row) => [row.shipment_id, row.consecutive_failures]));
  const rows = await db.shipment.findMany({
    where: { id: { in: [...failures.keys()] } },
    select: {
      id: true,
      merchant_id: true,
      carrier_account_id: true,
      carrier_code: true,
      tracking_code: true,
      current_status: true,
    },
    orderBy: { id: 'asc' },
  });
  return rows.map((row) => ({ ...row, failures: failures.get(row.id) ?? 0 }));
}
