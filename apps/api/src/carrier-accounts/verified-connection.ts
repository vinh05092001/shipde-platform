import { Prisma } from '@prisma/client';

type RawReader = Pick<Prisma.TransactionClient, '$queryRaw'>;

/**
 * FEAT-CAR-02 D22: true when this shop holds scoped verification evidence for a carrier account,
 * meaning a SUCCEEDED connection test (connect queue or explicit test), checked after `since`
 * (the onboarding reset epoch), of an account that is ACTIVE with an environment, while the
 * tested credential version is still the account's current one. A saved, queued, failed or
 * legacy account never counts, and neither does a test of a credential that was rotated since.
 */
export async function hasVerifiedConnection(
  db: RawReader,
  merchantId: string,
  since: Date | null
): Promise<boolean> {
  const after = since ? Prisma.sql` AND r.checked_at > ${since}` : Prisma.empty;
  const rows = await db.$queryRaw<unknown[]>`
    SELECT 1 FROM carrier_test_requests r
    JOIN carrier_accounts a ON a.merchant_id = r.merchant_id AND a.id = r.account_id
    JOIN carrier_credential_versions v
      ON v.merchant_id = r.merchant_id AND v.account_id = r.account_id AND v.version = r.version
    WHERE r.merchant_id = ${merchantId}::uuid AND r.status = 'SUCCEEDED'
      AND r.checked_at IS NOT NULL${after}
      AND a.status = 'ACTIVE' AND a.environment IS NOT NULL
      AND a.encrypted_credentials = v.id::text
    LIMIT 1`;
  return rows.length > 0;
}
