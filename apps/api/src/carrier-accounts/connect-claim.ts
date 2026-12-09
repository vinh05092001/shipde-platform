import { Prisma } from '@prisma/client';
import type { PrismaService } from '../prisma/prisma.service';

/** D9: a claim covers one request: vault, a 5 s probe and the record commit fit well inside it. */
export const LEASE_MS = 60_000;
/** D9: a request claimed this many times without a recorded outcome is closed without a probe. */
export const MAX_ATTEMPTS = 3;
/** Environments a connected account can be in (CAR-02 D4). */
export const ENVIRONMENTS = ['sandbox', 'production'] as const;

type Route = { carrier: 'GHN' | 'GHTK'; environment: string };

export type ClaimedConnect = {
  carrier_code: Route['carrier'];
  id: string;
  merchant_id: string;
  account_id: string;
  version: number;
  /** Claims of this request so far, this one included. */
  attempts: number;
  environment: string;
};

/**
 * One READ COMMITTED statement: the oldest unleased CONNECT request of an account in a
 * serviceable environment is locked with SKIP LOCKED, leased and stamped with the claim token.
 * The outer WHERE re-checks status and lease on the locked row version, so two consumers never
 * hold the same request; a crashed consumer's lease expires and the request is claimed again.
 */
export async function claimNext(
  db: PrismaService,
  routes: readonly Route[],
  token: string,
  merchantId?: string
): Promise<ClaimedConnect | null> {
  const shop = merchantId ? Prisma.sql` AND r.merchant_id = ${merchantId}::uuid` : Prisma.empty;
  const pairs = routes.map((r) => Prisma.sql`(${r.carrier}::"CarrierCodeEnum", ${r.environment})`);
  const rows = await db.$queryRaw<ClaimedConnect[]>`
    WITH due AS (
      SELECT r.id, a.carrier_code, a.environment FROM carrier_test_requests r
      JOIN carrier_accounts a ON a.id = r.account_id AND a.merchant_id = r.merchant_id
      WHERE r.operation = 'CONNECT' AND r.status = 'PENDING'
        AND (r.lease_until IS NULL OR r.lease_until <= now())
        AND (a.carrier_code, a.environment) IN (${Prisma.join(pairs)})${shop}
      ORDER BY r.created_at, r.id
      LIMIT 1
      FOR UPDATE OF r SKIP LOCKED
    )
    UPDATE carrier_test_requests AS t
    SET claim_token = ${token}::uuid, attempts = t.attempts + 1,
      lease_until = now() + ${LEASE_MS}::int * interval '1 millisecond'
    FROM due
    WHERE t.id = due.id AND t.status = 'PENDING'
      AND (t.lease_until IS NULL OR t.lease_until <= now())
    RETURNING t.id::text AS id, t.merchant_id::text AS merchant_id,
      t.account_id::text AS account_id, t.version AS version, t.attempts AS attempts,
      due.carrier_code AS carrier_code, due.environment AS environment`;
  return rows[0] ?? null;
}

/**
 * Locks the request only while this claim still holds it (lock order: account, then request, as
 * the A1 record does). Null means another consumer took the request over or it was settled.
 */
export async function holdClaim(
  tx: Prisma.TransactionClient,
  claim: ClaimedConnect,
  token: string
): Promise<boolean> {
  await tx.$queryRaw`SELECT id FROM carrier_accounts WHERE merchant_id = ${claim.merchant_id}::uuid AND id = ${claim.account_id}::uuid FOR UPDATE`;
  const held = await tx.$queryRaw<unknown[]>`
    SELECT 1 FROM carrier_test_requests
    WHERE id = ${claim.id}::uuid AND merchant_id = ${claim.merchant_id}::uuid
      AND claim_token = ${token}::uuid AND status = 'PENDING'
    FOR UPDATE`;
  return held.length > 0;
}
