import type { Prisma } from '@prisma/client';
import { CanonicalPermissionCode, type PickupRequest } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import {
  orderInScope,
  orderOrigin,
  orderScopes,
  type OrderOrigin,
  type OrderScopes,
  type ScopeGrant,
} from '../orders/order-scope';
import type { ActorContext } from '../rbac/rbac.dto';
import type { RbacService } from '../rbac/rbac.service';
import type { Shift } from './pickup-request-input';

/** RBAC matrix "Print/hand over" (D6): owner, ops manager, order operator, warehouse. */
export const PICKUP_PERMISSION = CanonicalPermissionCode.SHIPMENT_PRINT_HANDOVER;

type Tx = Prisma.TransactionClient;
export type ShipmentRow = {
  id: string;
  carrier_account_id: string;
  carrier_code: PickupRequest['carrier_code'];
  current_status: string;
  branch_id: string | null;
  warehouse_id: string | null;
};

/** Order scopes plus the FEAT-RBAC-02 carrier-account grant (D6). */
export type PickupScopes = OrderScopes & { accounts: ScopeGrant };
const UUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

/**
 * Branch, warehouse and carrier-account scopes read in the caller's snapshot. The system Owner holds
 * every account, as in `accountScope`; anyone else holds `*` or the listed account ids. Empty denies.
 */
export async function pickupScopes(
  tx: Tx,
  actor: ActorContext,
  permissions: Set<string>
): Promise<PickupScopes> {
  const scopes = await orderScopes(tx, actor, permissions);
  if (actor.role === 'OWNER' && !actor.customRoleId)
    return { ...scopes, accounts: { all: true, ids: [] } };
  const user = await tx.user.findFirst({
    where: { id: actor.userId, merchant_id: actor.merchantId },
    select: { carrier_account_scopes: true },
  });
  const grants = user?.carrier_account_scopes ?? [];
  const ids = grants.filter((g) => UUID.test(g)).map((g) => g.toLowerCase());
  return { ...scopes, accounts: { all: grants.includes('*'), ids } };
}

const accountAllowed = (scopes: PickupScopes, account: string) =>
  scopes.accounts.all || scopes.accounts.ids.includes(account.toLowerCase());

/** Read rule: the order read rule plus the carrier account; tenant-wide search widens reads only. */
export function pickupReadable(scopes: PickupScopes, origin: OrderOrigin, account: string) {
  return orderInScope(scopes, origin) && (scopes.tenantWide || accountAllowed(scopes, account));
}

/**
 * The read rule as a query filter over stored requests (D11): tenant-wide search reads every request;
 * otherwise the pickup warehouse and carrier account must both be granted. Empty grants match nothing.
 */
export function pickupReadableWhere(scopes: PickupScopes): Prisma.PickupRequestWhereInput {
  if (scopes.tenantWide) return {};
  const { warehouses, accounts } = scopes;
  return {
    ...(!warehouses.all && { warehouse_id: { in: warehouses.ids } }),
    ...(!accounts.all && { carrier_account_id: { in: accounts.ids } }),
  };
}

/** Write rule: a resolved warehouse inside warehouse/branch grants and a granted carrier account. */
export function pickupWritable(scopes: PickupScopes, origin: OrderOrigin, account: string) {
  const own = { ...scopes, tenantWide: false };
  return !!origin.warehouse_id && orderInScope(own, origin) && accountAllowed(scopes, account);
}

/** Locks the actor and reads permissions and scopes in the caller's snapshot (write route, D6). */
export async function authorize(
  rbac: RbacService,
  tx: Tx,
  actor: ActorContext
): Promise<PickupScopes> {
  const { actorSnapshot, permSet } = await rbac.lockAndAuthorizeActor(tx, actor, []);
  if (actorSnapshot.role === 'PLATFORM_ADMIN' || !permSet.has(PICKUP_PERMISSION))
    throw new CanonicalApiException(
      403,
      'FORBIDDEN_PERMISSION_REQUIRED',
      'Bạn không có quyền yêu cầu lấy hàng'
    );
  return pickupScopes(tx, actorSnapshot, permSet);
}

/** Resolves each shipment's stored branch and warehouse to shop rows, once per distinct pair. */
export async function resolveOrigins(tx: Tx, merchant_id: string, rows: ShipmentRow[]) {
  const seen = new Map<string, OrderOrigin>();
  const out: OrderOrigin[] = [];
  for (const { branch_id, warehouse_id } of rows) {
    const key = JSON.stringify([branch_id, warehouse_id]);
    if (!seen.has(key))
      seen.set(key, await orderOrigin(tx, merchant_id, { branch_id, warehouse_id }));
    out.push(seen.get(key)!);
  }
  return out;
}

/** The request's shipments in id order, read with the request (detail and list). */
export const VIEW_INCLUDE = {
  items: {
    select: { shipment_id: true },
    orderBy: { shipment_id: 'asc' },
  },
} satisfies Prisma.PickupRequestInclude;
type ViewRow = Prisma.PickupRequestGetPayload<{ include: typeof VIEW_INCLUDE }>;

/** A stored request read with VIEW_INCLUDE, as the contract types it. */
export function toPickupView(row: ViewRow): PickupRequest {
  return {
    id: row.id,
    status: row.status as PickupRequest['status'],
    carrier_account_id: row.carrier_account_id,
    carrier_code: row.carrier_code,
    warehouse_id: row.warehouse_id,
    pickup_date: row.pickup_date.toISOString().slice(0, 10),
    shift: row.shift as Shift,
    window_start: row.window_start.toISOString(),
    window_end: row.window_end.toISOString(),
    shipment_ids: row.items.map((item) => item.shipment_id),
    created_by: row.created_by,
    created_at: row.created_at.toISOString(),
    cancelled_at: row.cancelled_at?.toISOString() ?? null,
    cancelled_by: row.cancelled_by,
  };
}

/** The stored request with its shipments, as the contract types it. */
export async function pickupView(tx: Tx, merchant_id: string, id: string): Promise<PickupRequest> {
  const row = await tx.pickupRequest.findFirst({
    where: { id, merchant_id },
    include: VIEW_INCLUDE,
  });
  if (!row) throw new Error('pickup request missing');
  return toPickupView(row);
}
