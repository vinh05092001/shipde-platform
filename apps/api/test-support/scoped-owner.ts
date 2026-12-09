import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';

type Db = Pick<PrismaClient, 'permission' | 'role' | 'user'>;

/**
 * The system Owner (role OWNER, no custom role) is shop-wide (FEAT-WH-01), so a test that checks
 * warehouse or branch scope enforcement on an Owner fixture first narrows that Owner with a custom
 * role holding every permission. The Owner keeps the same permissions but is held to the stored
 * `warehouse_scopes`/`store_scopes`. The role belongs to the merchant and is removed with it.
 */
export async function narrowOwner(db: Db, merchantId: string, userId: string): Promise<string> {
  const permissions = await db.permission.findMany({ select: { id: true } });
  const name = `Owner scoped ${randomUUID().slice(0, 8)}`;
  const role = await db.role.create({
    data: {
      merchant_id: merchantId,
      name,
      name_lower: name.toLowerCase(),
      is_system: false,
      permissions: { create: permissions.map((p) => ({ permission_id: p.id })) },
    },
  });
  await db.user.update({
    where: { id: userId, merchant_id: merchantId },
    data: { custom_role_id: role.id },
  });
  return role.id;
}
