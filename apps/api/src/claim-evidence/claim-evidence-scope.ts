import type { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import {
  orderInScope,
  type OrderOrigin,
  type OrderScopes,
  type ScopeGrant,
} from '../orders/order-scope';
import type { ActorContext } from '../rbac/rbac.dto';
import { isUserActiveStatus } from '../rbac/rbac.service';
import { isSessionExpired } from '../session/session.service';

/** Same canonical form `order-scope` resolves as an id; anything else is looked up as a code. */
const UUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/;

const forbidden = (message: string) => new CanonicalApiException(403, 'FORBIDDEN', message);

/**
 * D1: the session, user and role re-read in the caller's snapshot with ordinary reads, each pinned
 * to the session's shop (D7). System roles are platform rows and are read by code, as RBAC does.
 */
export async function readShopActor(tx: Prisma.TransactionClient, actor: ActorContext) {
  const merchant_id = actor.merchantId ?? null;
  const session =
    actor.sessionId && actor.userId
      ? await tx.deviceSession.findFirst({
          where: { id: actor.sessionId, user_id: actor.userId, merchant_id },
          select: { status: true, expires_at: true, last_active_at: true },
        })
      : null;
  if (!session || session.status !== 'ACTIVE' || isSessionExpired(session, new Date()))
    throw new CanonicalApiException(
      401,
      'SESSION_INVALID',
      'Phiên đăng nhập đã hết hạn hoặc bị thu hồi',
      false,
      'LOGIN'
    );
  if (!merchant_id) throw forbidden('Cần phiên làm việc của cửa hàng');
  const user = await tx.user.findFirst({
    where: { id: actor.userId, merchant_id },
    select: { status: true, role: true, custom_role_id: true },
  });
  if (!user || !isUserActiveStatus(user.status))
    throw forbidden('Người dùng không thuộc cửa hàng hiện tại');
  if (user.role === 'PLATFORM_ADMIN') throw forbidden('Cần phiên làm việc của cửa hàng');
  const select = { permissions: { select: { permission: { select: { code: true } } } } };
  const role = user.custom_role_id
    ? await tx.role.findFirst({ where: { id: user.custom_role_id, merchant_id }, select })
    : await tx.role.findFirst({ where: { code: user.role, is_system: true }, select });
  return {
    merchant_id,
    actor: { ...actor, role: user.role, customRoleId: user.custom_role_id ?? undefined },
    permissions: new Set((role?.permissions ?? []).map((rp) => rp.permission.code)),
  };
}

/**
 * D2: a branch or warehouse a claim or evidence record names (resolved by `orderOrigin`) must be
 * granted. Tenant-wide search widens the shipment read only, never a record's own dimensions.
 */
export function recordVisible(scopes: OrderScopes, origin: OrderOrigin) {
  if (origin.branch_id === null && origin.warehouse_id === null) return true;
  return orderInScope({ ...scopes, tenantWide: false }, origin);
}

type Kind = 'branch' | 'warehouse';

/**
 * The stored values (id or code) that `orderOrigin` resolves to a granted row; null when every row
 * is granted. A code that is another row's id resolves to that row, so it is left out.
 */
async function grantedRefs(
  tx: Prisma.TransactionClient,
  kind: Kind,
  merchant_id: string,
  grant: ScopeGrant
): Promise<string[] | null> {
  if (grant.all) return null;
  if (grant.ids.length === 0) return [];
  const find = (ids: string[]) => {
    const args = { where: { merchant_id, id: { in: ids } }, select: { id: true, code: true } };
    return kind === 'branch' ? tx.branch.findMany(args) : tx.warehouse.findMany(args);
  };
  const rows = await find(grant.ids);
  const uuidCodes = rows.map((r) => r.code).filter((code) => UUID.test(code));
  const taken = new Set(uuidCodes.length ? (await find(uuidCodes)).map((r) => r.id) : []);
  const refs = rows.flatMap((r) => (taken.has(r.code) ? [r.id] : [r.id, r.code]));
  return [...new Set(refs)];
}

/**
 * D2/D5: the same visibility as `recordVisible`, as a filter on a record's `branch_id` and
 * `warehouse_id`, so hidden records never take a place in a bounded source query.
 */
export async function recordScopeWhere(
  tx: Prisma.TransactionClient,
  merchant_id: string,
  scopes: OrderScopes
) {
  const branches = await grantedRefs(tx, 'branch', merchant_id, scopes.branches);
  const warehouses = await grantedRefs(tx, 'warehouse', merchant_id, scopes.warehouses);
  return {
    AND: [
      branches ? { OR: [{ branch_id: null }, { branch_id: { in: branches } }] } : {},
      warehouses ? { OR: [{ warehouse_id: null }, { warehouse_id: { in: warehouses } }] } : {},
    ],
  } satisfies Prisma.AttachmentWhereInput & Prisma.CarrierStatementWhereInput;
}
