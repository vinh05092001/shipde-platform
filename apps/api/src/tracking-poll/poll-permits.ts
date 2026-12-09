import { randomUUID } from 'node:crypto';
import type { CarrierCodeEnum } from '@prisma/client';
import type { TrackingPollConfig } from '@shipde/config';
import type { PrismaService } from '../prisma/prisma.service';
import { POLL_LIMITS } from './poll-policy';

type PermitStore = Pick<PrismaService, '$queryRaw' | '$executeRaw'>;

type Permit = { slot: number; token: string; spacingMs: number };

/** Split integer calls/second among slots. Each slot spaces starts and admits one call at a time.
 * The atomic upsert rechecks availability if two replicas pick the same slot. A crash expires the
 * permit just like a shipment claim. No database connection is held during a carrier call.
 */
export async function takePermit(
  db: PermitStore,
  carrier: CarrierCodeEnum,
  config: TrackingPollConfig
): Promise<Permit | null> {
  const rps = config.TRACKING_POLL_CARRIER_RPS;
  const slots = Math.min(config.TRACKING_POLL_CARRIER_CONCURRENCY, rps);
  const token = randomUUID();
  const [permit] = await db.$queryRaw<{ slot: number }[]>`
    INSERT INTO tracking_poll_permits AS permits (carrier_code, slot, token, available_at)
    SELECT ${carrier}::"CarrierCodeEnum", n, ${token}::uuid,
      statement_timestamp() + ${POLL_LIMITS.leaseMs}::int * interval '1 millisecond'
    FROM generate_series(0, ${slots - 1}::int) AS n
    LEFT JOIN tracking_poll_permits p ON p.carrier_code = ${carrier}::"CarrierCodeEnum" AND p.slot = n
    WHERE p.available_at IS NULL OR p.available_at <= statement_timestamp()
    ORDER BY p.available_at NULLS FIRST, n LIMIT 1
    ON CONFLICT (carrier_code, slot) DO UPDATE SET token = excluded.token, available_at = excluded.available_at
    WHERE permits.available_at <= statement_timestamp()
    RETURNING slot`;
  if (!permit) return null;
  const share = Math.floor(rps / slots) + Number(permit.slot < rps % slots);
  return { slot: permit.slot, token, spacingMs: Math.ceil(1000 / share) };
}

export async function releasePermit(
  db: PermitStore,
  carrier: CarrierCodeEnum,
  permit: Permit,
  elapsedMs: number
) {
  const cooldown = Math.max(0, permit.spacingMs - Math.floor(elapsedMs));
  await db.$executeRaw`
    UPDATE tracking_poll_permits SET token = NULL,
      available_at = statement_timestamp() + ${cooldown}::int * interval '1 millisecond'
    WHERE carrier_code = ${carrier}::"CarrierCodeEnum" AND slot = ${permit.slot}::int AND token = ${permit.token}::uuid`;
}
