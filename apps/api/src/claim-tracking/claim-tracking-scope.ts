import type { Prisma } from '@prisma/client';
import {
  orderInScope,
  orderOrigin,
  orderScopes,
  type OrderOrigin,
  type OrderScopes,
} from '../orders/order-scope';
import type { ActorContext } from '../rbac/rbac.dto';

/** The claim's own branch/warehouse and its shipment's, as read with the session `merchant_id`. */
export interface ClaimPlaces {
  branch_id: string | null;
  warehouse_id: string | null;
  shipment_branch_id: string | null;
  shipment_warehouse_id: string | null;
}

/** D1: a write needs a warehouse or branch grant; tenant-wide search never grants one. */
export function writable(scopes: OrderScopes, origin: OrderOrigin): boolean {
  if (scopes.branches.all && scopes.warehouses.all) return true;
  return orderInScope({ ...scopes, tenantWide: false }, origin);
}

/**
 * D1 (A1 writes) and D9 (A2 read): the actor needs a grant on the claim's shipment and on every
 * branch or warehouse the claim names. False answers the same 404 as a missing claim.
 */
export async function claimReachable(
  tx: Prisma.TransactionClient,
  actor: ActorContext,
  permissions: Set<string>,
  merchant_id: string,
  claim: ClaimPlaces
): Promise<boolean> {
  const scopes = await orderScopes(tx, actor, permissions);
  const shipment = {
    branch_id: claim.shipment_branch_id,
    warehouse_id: claim.shipment_warehouse_id,
  };
  if (!writable(scopes, await orderOrigin(tx, merchant_id, shipment))) return false;
  const named = claim.branch_id !== null || claim.warehouse_id !== null;
  return !named || writable(scopes, await orderOrigin(tx, merchant_id, claim));
}
