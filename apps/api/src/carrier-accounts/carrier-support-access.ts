import type { Prisma } from '@prisma/client';
import { authorizePlatformAdmin, sessionInvalid } from '../admin-jobs/admin-jobs.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { supportAccessRequired, supportReadOnly } from '../support-access/support-grant.guard';
import type { Grants } from './carrier-account-scope';

export type CarrierSupport = { grantId: string };

export async function assertCarrierSupport(
  tx: Prisma.TransactionClient,
  actor: ActorContext,
  support: CarrierSupport,
  write: boolean
): Promise<{ grants: Grants; shop_name: string; grant_expires_at: string; can_write: boolean }> {
  if (!actor.userId || !actor.sessionId) throw sessionInvalid();
  if (!actor.merchantId) throw supportAccessRequired();
  if (write) {
    await tx.$queryRaw`SELECT s.id FROM device_sessions s JOIN users u ON u.id = s.user_id
      WHERE s.id = ${actor.sessionId}::uuid AND u.id = ${actor.userId}::uuid FOR SHARE OF s, u`;
  }
  await authorizePlatformAdmin(tx, { userId: actor.userId, sessionId: actor.sessionId });
  const shop = await tx.merchant.findUnique({
    where: { id: actor.merchantId },
    select: { lifecycle_state: true, name: true },
  });
  if (!shop || shop.lifecycle_state === 'CLOSED' || (write && shop.lifecycle_state !== 'ACTIVE'))
    throw supportAccessRequired();
  // Evaluate the database clock after the row locks have been acquired.
  const [grant] = await tx.$queryRaw<{ scope: string; expires_at: Date }[]>`
    WITH locked_grant AS MATERIALIZED (
      SELECT g.scope, g.expires_at FROM support_access_grants g
      JOIN users u ON u.id = g.granted_by AND u.merchant_id = g.merchant_id
      WHERE g.merchant_id = ${actor.merchantId}::uuid AND g.id = ${support.grantId}::uuid
        AND u.role = 'OWNER' AND u.custom_role_id IS NULL
        AND g.purpose = 'CARRIER_CONNECTION' AND g.revoked_at IS NULL
        AND g.expires_at <= g.granted_at + interval '72 hours'
      FOR SHARE OF g, u
    )
    SELECT scope, expires_at FROM locked_grant WHERE expires_at > clock_timestamp()`;
  if (!grant || !['READ_ONLY', 'READ_WRITE'].includes(grant.scope)) throw supportAccessRequired();
  if (write && grant.scope !== 'READ_WRITE') throw supportReadOnly();
  return {
    grants: {
      owner: false,
      store_scopes: ['*'],
      warehouse_scopes: ['*'],
      carrier_account_scopes: ['*'],
    },
    shop_name: shop.name,
    grant_expires_at: grant.expires_at.toISOString(),
    can_write: grant.scope === 'READ_WRITE',
  };
}
