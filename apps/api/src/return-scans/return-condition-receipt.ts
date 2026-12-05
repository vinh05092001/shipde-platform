import type { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import { isUuid } from '../orders/order-input';
import type { OrderScopes } from '../orders/order-scope';
import { type Access, notFound, shipmentAccess } from './return-scan-access';

type Tx = Prisma.TransactionClient;

/** The checklist columns every checklist response reads (A1 view plus the A2 revision). */
export const CHECK_FIELDS = {
  id: true,
  return_record_id: true,
  package_state: true,
  seal_state: true,
  item_state: true,
  received_quantity: true,
  expected_quantity: true,
  damage_state: true,
  outcome: true,
  checked_at: true,
  checked_by: true,
  request_hash: true,
  revision: true,
  corrected_at: true,
  corrected_by: true,
} as const;

/**
 * D5: a scanned return receipt of the session shop the caller can see, with its shipment and the
 * caller's access to it. A foreign, unknown, unscanned or malformed id, or a parcel outside the
 * caller's scope, is one 404. `write` is required to check or correct; reading needs `read` (D9).
 */
export async function scannedReceipt(
  tx: Tx,
  merchant_id: string,
  scopes: OrderScopes,
  receiptId: string,
  need: Exclude<Access, 'none'>
) {
  const record = isUuid(receiptId)
    ? await tx.returnRecord.findFirst({
        where: { id: receiptId, merchant_id, received_at: { not: null } },
        select: {
          id: true,
          shipment: {
            select: {
              id: true,
              order_id: true,
              tracking_code: true,
              branch_id: true,
              warehouse_id: true,
            },
          },
        },
      })
    : null;
  const access = record ? await shipmentAccess(tx, merchant_id, scopes, record.shipment) : 'none';
  if (!record || access === 'none') notFound();
  if (need === 'write' && access !== 'write')
    throw new CanonicalApiException(
      403,
      'SCOPE_FORBIDDEN',
      'Bạn không được kiểm tra hàng hoàn của kho hoặc chi nhánh này'
    );
  const shipment = record.shipment;
  return {
    record,
    shipment,
    receipt: { shipment_id: shipment.id, waybill: shipment.tracking_code },
  };
}
