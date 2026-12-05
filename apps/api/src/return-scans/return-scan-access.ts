import type { Prisma, ReturnRecord, Shipment } from '@prisma/client';
import { CanonicalPermissionCode, type ReturnScanReceipt } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { orderInScope, orderOrigin, orderScopes, type OrderScopes } from '../orders/order-scope';
import type { ActorContext } from '../rbac/rbac.dto';
import type { RbacService } from '../rbac/rbac.service';

/** RBAC matrix "Receive return/evidence" (Owner A, Warehouse A). No new permission (D4). */
export const RETURN_SCAN_PERMISSION = CanonicalPermissionCode.SHIPMENT_RECEIVE_RETURN;
/** D5: the canonical shipment states in which a parcel is on its way back (FEAT-RET-01 D2). */
export const EXPECTED_RETURN_STATUSES: readonly string[] = ['RETURNING', 'RETURNED'];

type Tx = Prisma.TransactionClient;
export type Access = 'none' | 'read' | 'write';

export function notFound(): never {
  throw new CanonicalApiException(
    404,
    'RESOURCE_NOT_FOUND',
    'Không tìm thấy vận đơn này trong cửa hàng',
    false,
    'CHECK_WAYBILL'
  );
}

export function conflict(
  code: string,
  message: string,
  next_action: string,
  extra?: object
): never {
  throw new CanonicalApiException(409, code, message, false, next_action, undefined, undefined, {
    ...extra,
  });
}

/**
 * Locks the actor and reads its permissions and grants in the caller's snapshot, so a revocation
 * after the guard ran is honoured by the same transaction that writes the receipt (D4).
 */
export async function authorize(rbac: RbacService, tx: Tx, actor: ActorContext) {
  const { actorSnapshot, permSet } = await rbac.lockAndAuthorizeActor(tx, actor, []);
  if (actorSnapshot.role === 'PLATFORM_ADMIN' || !permSet.has(RETURN_SCAN_PERMISSION))
    throw new CanonicalApiException(403, 'FORBIDDEN', 'Bạn không có quyền nhận hàng hoàn');
  return orderScopes(tx, actorSnapshot, permSet);
}

/**
 * D5: the merged order read rule decides whether the parcel is visible at all; receiving it is a
 * write, so tenant-wide search never counts and every present dimension must be granted. A parcel
 * naming neither warehouse nor branch can be received only by a user granted every warehouse and
 * every branch (the Owner).
 */
export async function shipmentAccess(
  tx: Tx,
  merchant_id: string,
  scopes: OrderScopes,
  shipment: Pick<Shipment, 'branch_id' | 'warehouse_id'>
): Promise<Access> {
  const origin = await orderOrigin(tx, merchant_id, shipment);
  if (!orderInScope(scopes, origin)) return 'none';
  if (scopes.branches.all && scopes.warehouses.all) return 'write';
  return orderInScope({ ...scopes, tenantWide: false }, origin) ? 'write' : 'read';
}

type ReceiptShipment = Pick<Shipment, 'id' | 'order_id' | 'tracking_code' | 'carrier_code'>;
type ReceiptRow = Pick<ReturnRecord, 'id' | 'received_at' | 'received_by' | 'device_scanned_at'>;

/**
 * The receipt as the contract shows it: ids, waybill, the server time and user of the scan and the
 * device time the offline queue reported, or null (D9).
 */
export function receiptView(shipment: ReceiptShipment, record: ReceiptRow): ReturnScanReceipt {
  if (!record.received_at || !record.received_by) throw new Error('return receipt incomplete');
  return {
    id: record.id,
    shipment_id: shipment.id,
    order_id: shipment.order_id,
    waybill: shipment.tracking_code,
    carrier_code: shipment.carrier_code,
    status: 'SCANNED',
    received_at: record.received_at.toISOString(),
    received_by: record.received_by,
    device_scanned_at: record.device_scanned_at?.toISOString() ?? null,
  };
}
