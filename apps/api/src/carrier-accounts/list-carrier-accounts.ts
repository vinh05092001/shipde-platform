import type { Prisma } from '@prisma/client';
import { accountStatuses } from '../carrier-health/call-stats';
import { accountScope, type Grants } from './carrier-account-scope';
import { carrierConnectAttributions } from './carrier-connect-attribution';

export async function listCarrierAccounts(
  tx: Prisma.TransactionClient,
  merchantId: string,
  grants: Grants,
  page: { page: number; page_size: number }
) {
  const rows = await tx.carrierAccount.findMany({
    // Legacy rows have no environment and stay outside this projection until migrated (A2).
    where: {
      AND: [{ merchant_id: merchantId, environment: { not: null } }, accountScope(grants)],
    },
    select: {
      id: true,
      carrier_code: true,
      label: true,
      environment: true,
      permission_profile: true,
      merchant_id: true,
      warehouse_id: true,
      status: true,
      credential_versions: {
        where: { merchant_id: merchantId, status: 'CURRENT' },
        select: { expires_at: true },
        // Detect ambiguous historical state without reading the full version history.
        take: 2,
      },
      created_at: true,
    },
    orderBy: [{ created_at: 'asc' }, { id: 'asc' }],
    skip: (page.page - 1) * page.page_size,
    take: page.page_size,
  });
  // FEAT-CAR-07 AC-06: the health view's status, evaluated in this same snapshot.
  const health = await accountStatuses(
    tx,
    merchantId,
    rows.map((r) => r.id)
  );
  const attribution = grants.owner
    ? await carrierConnectAttributions(
        tx,
        merchantId,
        rows.map((r) => r.id)
      )
    : undefined;
  return rows.map((r) => ({
    ...(attribution?.has(r.id) && { connected_by_support: attribution.get(r.id) }),
    id: r.id,
    carrier_code: r.carrier_code,
    alias: r.label,
    environment: r.environment,
    permission_profile: r.permission_profile,
    scope: { shop_id: r.merchant_id, warehouse_id: r.warehouse_id },
    status: r.status,
    health: health.get(r.id) ?? 'UNKNOWN',
    credential_expires_at:
      r.status !== 'REVOKED' && r.credential_versions.length === 1
        ? (r.credential_versions[0]?.expires_at?.toISOString() ?? null)
        : null,
    created_at: r.created_at.toISOString(),
  }));
}
