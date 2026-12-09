import type { Prisma } from '@prisma/client';
import { CanonicalApiException } from './auth.service';

/**
 * FEAT-ADM-06 D5: per-shop resource limits. NULL (or no row) is unlimited. Limits are checked
 * only when something is added (create, invite, reactivate); lowering a limit below current
 * usage never removes anything, it only blocks the next addition.
 */
export const LIMIT_KEYS = [
  'max_active_users',
  'max_warehouses',
  'max_branches',
  'max_carrier_accounts',
] as const;
export type LimitKey = (typeof LIMIT_KEYS)[number];
export type ShopLimits = Record<LimitKey, number | null>;
export type ShopUsage = Record<LimitKey, number>;

export const UNLIMITED: ShopLimits = {
  max_active_users: null,
  max_warehouses: null,
  max_branches: null,
  max_carrier_accounts: null,
};

const LABELS: Record<LimitKey, string> = {
  max_active_users: 'người dùng (gồm lời mời đang chờ)',
  max_warehouses: 'kho',
  max_branches: 'chi nhánh',
  max_carrier_accounts: 'tài khoản hãng',
};

type Tx = Pick<
  Prisma.TransactionClient,
  'shopLimit' | 'user' | 'invitation' | 'warehouse' | 'branch' | 'carrierAccount' | '$executeRaw'
>;

export async function readLimits(tx: Pick<Tx, 'shopLimit'>, merchant_id: string) {
  const row = await tx.shopLimit.findUnique({ where: { merchant_id } });
  return {
    version: row?.version ?? 0,
    limits: row ? Object.fromEntries(LIMIT_KEYS.map((k) => [k, row[k] ?? null])) : { ...UNLIMITED },
  } as { version: number; limits: ShopLimits };
}

/** What each limit counts. Active users include pending, unexpired invitations (D5). */
export async function countUsage(
  tx: Tx,
  merchant_id: string,
  key: LimitKey,
  now = new Date()
): Promise<number> {
  switch (key) {
    case 'max_active_users': {
      const [users, invitations] = await Promise.all([
        tx.user.count({
          where: { merchant_id, status: { equals: 'active', mode: 'insensitive' } },
        }),
        tx.invitation.count({ where: { merchant_id, status: 'PENDING', expires_at: { gt: now } } }),
      ]);
      return users + invitations;
    }
    case 'max_warehouses':
      return tx.warehouse.count({
        where: { merchant_id, status: { equals: 'active', mode: 'insensitive' } },
      });
    case 'max_branches':
      return tx.branch.count({
        where: { merchant_id, status: { equals: 'ACTIVE', mode: 'insensitive' } },
      });
    case 'max_carrier_accounts':
      // Revoked accounts are terminal and never come back; every other state holds a slot.
      return tx.carrierAccount.count({
        where: {
          merchant_id,
          NOT: { status: { in: ['REVOKED', 'revoked', 'DISABLED', 'disabled'] } },
        },
      });
  }
}

export async function shopUsage(tx: Tx, merchant_id: string, now = new Date()) {
  const counts = await Promise.all(LIMIT_KEYS.map((k) => countUsage(tx, merchant_id, k, now)));
  return Object.fromEntries(LIMIT_KEYS.map((k, i) => [k, counts[i]])) as ShopUsage;
}

export function limitReached(key: LimitKey, current: number, limit: number) {
  return new CanonicalApiException(
    409,
    'SHOP_LIMIT_REACHED',
    `Cửa hàng đã dùng ${current}/${limit} ${LABELS[key]}`,
    false,
    'Liên hệ quản trị nền tảng để nâng hạn mức',
    undefined,
    undefined,
    { limit_key: key, current, limit }
  );
}

/**
 * Call inside the transaction that adds the resource, before the insert or status change.
 * When a limit is set, a no-op UPDATE of the shop's limits row serialises concurrent
 * additions so two requests cannot both take the last slot: a READ COMMITTED caller waits and
 * then counts the earlier commit; a REPEATABLE READ or SERIALIZABLE caller whose snapshot
 * predates a concurrent addition fails with a serialization error (the request can be retried)
 * instead of exceeding the limit.
 */
export async function assertWithinLimit(
  tx: Tx,
  merchant_id: string,
  key: LimitKey,
  adding = 1
): Promise<void> {
  const { limits } = await readLimits(tx, merchant_id);
  const limit = limits[key];
  if (limit === null) return;
  await tx.$executeRaw`UPDATE shop_limits SET updated_at = updated_at WHERE merchant_id = ${merchant_id}::uuid`;
  const current = await countUsage(tx, merchant_id, key);
  if (current + adding > limit) throw limitReached(key, current, limit);
}
