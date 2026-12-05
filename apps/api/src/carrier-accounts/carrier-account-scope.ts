import type { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import { inactivityThreshold } from '../session/session.service';
import { uuid } from './carrier-account-input';

/** D2: the list audience is the set of principals who may connect in the same scope. */
export const CONNECT_PERMISSION = 'iam:connect_observe_token';
/** RBAC matrix "Grant action permission": the owner or an explicitly delegated manager. */
export const GRANT_ACTION_PERMISSION = 'iam:grant_action_permission';

export interface Grants {
  owner: boolean;
  store_scopes: string[];
  warehouse_scopes: string[];
  carrier_account_scopes: string[];
}

export function forbidden(): never {
  throw new CanonicalApiException(403, 'FORBIDDEN', 'Không có quyền kết nối trong phạm vi này');
}

/**
 * Re-reads the session on the transaction's snapshot with every rule SessionService applies:
 * ACTIVE, not revoked, before its absolute expiry and inside the inactivity limit. A session that
 * lapsed after the guard ran is answered 401 SESSION_INVALID with next_action LOGIN.
 */
export async function assertLiveSession(
  db: Prisma.TransactionClient,
  actor: { sessionId?: string; userId?: string }
) {
  const { sessionId: id, userId: user_id } = actor;
  const now = new Date();
  const session =
    id && user_id
      ? await db.deviceSession.findFirst({
          where: {
            id,
            user_id,
            status: 'ACTIVE',
            is_revoked: false,
            expires_at: { gt: now },
            last_active_at: { gt: inactivityThreshold(now) },
          },
          select: { id: true },
        })
      : null;
  if (!session) {
    throw new CanonicalApiException(
      401,
      'SESSION_INVALID',
      'Phiên đăng nhập đã hết hạn hoặc bị thu hồi',
      false,
      'LOGIN'
    );
  }
}

/** Reads the live membership; permissions come from RbacService on the same client. */
export async function loadGrants(
  db: Prisma.TransactionClient,
  actor: { userId?: string; merchantId?: string },
  permissions: Set<string>,
  required: string = CONNECT_PERMISSION
): Promise<Grants> {
  const user = actor.userId
    ? await db.user.findFirst({
        where: { id: actor.userId, merchant_id: actor.merchantId },
        select: {
          role: true,
          custom_role_id: true,
          store_scopes: true,
          warehouse_scopes: true,
          carrier_account_scopes: true,
        },
      })
    : null;
  if (!user || user.role === 'PLATFORM_ADMIN' || !permissions.has(required)) forbidden();
  const { role, custom_role_id, ...scopes } = user;
  return { owner: role === 'OWNER' && !custom_role_id, ...scopes };
}

/**
 * An ACTION request needs the grant permission on top of the connect permission (AC-06). It is
 * stored as requested only; capability evidence stays with CAR-04/CAR-06.
 */
export function authorizeProfile(permissions: Set<string>, profile: string) {
  if (profile === 'ACTION' && !permissions.has(GRANT_ACTION_PERMISSION)) forbidden();
}

/** Row filter applied before projection; non-owners see only accounts inside their grants. */
export function accountScope(g: Grants): Prisma.CarrierAccountWhereInput {
  if (g.owner) return {};
  const warehouses = g.warehouse_scopes;
  const allWarehouses = warehouses.includes('*');
  const accounts = g.carrier_account_scopes.includes('*')
    ? {}
    : { id: { in: g.carrier_account_scopes.filter((s) => uuid.test(s)) } };
  if (allWarehouses && g.store_scopes.includes('*')) return accounts;
  if (allWarehouses) return { ...accounts, warehouse_id: { not: null } };
  const ids = warehouses.filter((s) => uuid.test(s));
  return { ...accounts, warehouse: { OR: [{ id: { in: ids } }, { code: { in: warehouses } }] } };
}

/** Authorizes the requested shop/warehouse before any tenant-owned ID is trusted. */
export async function authorizeTarget(
  tx: Prisma.TransactionClient,
  g: Grants,
  tenant: string,
  shop: string,
  warehouse: string | null
) {
  // A new account cannot be inside an explicit account list, so non-owners need all accounts.
  if (shop !== tenant || (!g.owner && !g.carrier_account_scopes.includes('*'))) forbidden();
  const allWarehouses = g.owner || g.warehouse_scopes.includes('*');
  if (!warehouse) {
    if (!g.owner && !(allWarehouses && g.store_scopes.includes('*'))) forbidden();
    return;
  }
  const byGrant =
    allWarehouses || g.warehouse_scopes.includes(warehouse)
      ? {}
      : { code: { in: g.warehouse_scopes } };
  const target = await tx.warehouse.findFirst({
    where: { merchant_id: tenant, id: warehouse, ...byGrant },
    select: { id: true },
  });
  if (!target) forbidden();
}
