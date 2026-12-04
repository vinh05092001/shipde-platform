import type { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { isUserActiveStatus, type RbacService } from '../rbac/rbac.service';
import { orderScopes, type ScopeGrant } from '../orders/order-scope';
import { isSessionExpired } from '../session/session.service';

/** Same canonical form order-scope resolves ids by (lowercase hex). */
const UUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/;

const sessionInvalid = () =>
  new CanonicalApiException(
    401,
    'SESSION_INVALID',
    'Phiên đăng nhập đã hết hạn hoặc bị thu hồi',
    false,
    'LOGIN'
  );

/**
 * D6: re-reads the session, user, role and permissions with ordinary reads in the caller's
 * RepeatableRead transaction. A read-only endpoint takes no FOR UPDATE locks (they would deadlock
 * with role deletion and serialize every shop on the shared system role rows).
 */
export async function readActor(tx: Prisma.TransactionClient, rbac: RbacService, a: ActorContext) {
  if (!a.sessionId || !a.userId) throw sessionInvalid();
  const session = await tx.deviceSession.findFirst({
    where: { id: a.sessionId, user_id: a.userId, merchant_id: a.merchantId },
    select: { status: true, expires_at: true, last_active_at: true },
  });
  if (!session || session.status !== 'ACTIVE' || isSessionExpired(session, new Date())) {
    throw sessionInvalid();
  }
  const user = await tx.user.findUnique({
    where: { id: a.userId },
    select: { status: true, merchant_id: true, role: true, custom_role_id: true },
  });
  if (!user || !isUserActiveStatus(user.status) || user.merchant_id !== a.merchantId) {
    throw new CanonicalApiException(403, 'FORBIDDEN', 'Người dùng không thuộc cửa hàng hiện tại');
  }
  const actor: ActorContext = { ...a, role: user.role, customRoleId: user.custom_role_id };
  return { actor, permSet: new Set(await rbac.getActorPermissions(actor, tx)) };
}

/**
 * The stored references that resolve to a granted row exactly as order-scope `resolveRows` does:
 * a canonical UUID resolves to the row with that id first, otherwise to the row with that code. So a
 * granted row's code is dropped when it is a UUID that is also the id of another (ungranted) row.
 */
async function grantedRefs(
  tx: Prisma.TransactionClient,
  kind: 'branch' | 'warehouse',
  merchant_id: string,
  ids: string[]
): Promise<string[]> {
  if (ids.length === 0) return [];
  const where = { merchant_id, id: { in: ids } };
  const select = { id: true, code: true };
  const rows =
    kind === 'branch'
      ? await tx.branch.findMany({ where, select, take: ids.length })
      : await tx.warehouse.findMany({ where, select, take: ids.length });
  const uuidCodes = rows.map((r) => r.code).filter((c) => UUID.test(c) && !ids.includes(c));
  const clashWhere = { merchant_id, id: { in: uuidCodes } };
  const clashes = uuidCodes.length
    ? kind === 'branch'
      ? await tx.branch.findMany({ where: clashWhere, select, take: uuidCodes.length })
      : await tx.warehouse.findMany({ where: clashWhere, select, take: uuidCodes.length })
    : [];
  const shadowed = new Set(clashes.map((r) => r.id));
  return [...new Set([...ids, ...rows.map((r) => r.code).filter((c) => !shadowed.has(c))])];
}

/**
 * The resolved scope behind `shipmentScope`: tenant-wide, or per dimension the stored references
 * granted (null when every value is granted). FEAT-MIS-01 A2 binds the same references into SQL.
 */
export type ShipmentScopeRefs =
  | { tenantWide: true }
  | { tenantWide: false; branches: string[] | null; warehouses: string[] | null };

export async function shipmentScopeRefs(
  tx: Prisma.TransactionClient,
  actor: ActorContext,
  permSet: Set<string>
): Promise<ShipmentScopeRefs> {
  const scopes = await orderScopes(tx, actor, permSet);
  if (scopes.tenantWide) return { tenantWide: true };
  const refs = async (kind: 'branch' | 'warehouse', grant: ScopeGrant) =>
    grant.all ? null : grantedRefs(tx, kind, actor.merchantId, grant.ids);
  return {
    tenantWide: false,
    branches: await refs('branch', scopes.branches),
    warehouses: await refs('warehouse', scopes.warehouses),
  };
}

/** An empty grant leaves only "dimension absent"; `in: []` matches nothing (empty scope denies). */
function dimension(field: 'branch_id' | 'warehouse_id', refs: string[] | null) {
  return refs === null ? {} : { OR: [{ [field]: null }, { [field]: { in: refs } }] };
}

/**
 * D7: the FEAT-RBAC-02 read rule orders use (`orderInScope`), expressed as a query on the shipment's
 * own branch and warehouse: every present dimension must be granted, and a shipment with neither is
 * visible only to tenant-wide readers (the system Owner or `search:tenant_wide`).
 */
export async function shipmentScope(
  tx: Prisma.TransactionClient,
  actor: ActorContext,
  permSet: Set<string>
): Promise<Prisma.ShipmentWhereInput> {
  const refs = await shipmentScopeRefs(tx, actor, permSet);
  if (refs.tenantWide) return {};
  return {
    AND: [
      { NOT: { branch_id: null, warehouse_id: null } },
      dimension('branch_id', refs.branches),
      dimension('warehouse_id', refs.warehouses),
    ],
  };
}
