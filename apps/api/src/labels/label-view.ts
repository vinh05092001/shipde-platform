import type { CarrierCodeEnum, ShipmentStatusEnum } from '@prisma/client';
import { formatStructuredLog } from '@shipde/config';
import { CanonicalApiException } from '../auth/auth.service';
import { maskIdentifier } from '../invitations/invitations.service';
import type { LabelValidity } from './label-validity';

/** D2: the approved normalized rendering, and the fallback whenever the carrier gives no label. */
export const LABEL_SOURCE = 'SHIPDE_NORMALIZED' as const;
/** D10: the carrier's own label, fetched through the adapter `getLabel`. */
export const CARRIER_SOURCE = 'CARRIER' as const;
/** D3: the barcode encodes the stored (already upper-case, space-free) tracking code. */
export const BARCODE_SYMBOLOGY = 'CODE128' as const;

/** D4: no waybill exists yet (DRAFT) or the label is void (CANCELLED, BR-LBL-01). */
const NO_LABEL: Readonly<Record<string, { code: string; message: string }>> = Object.freeze({
  DRAFT: { code: 'NOT_CREATED', message: 'Vận đơn chưa được tạo với hãng' },
  CANCELLED: { code: 'CANCELLED', message: 'Vận đơn đã hủy, nhãn cũ không còn dùng được' },
});

export type LabelShipmentRow = {
  id: string;
  order_id: string;
  order_code: string;
  carrier_code: CarrierCodeEnum;
  tracking_code: string;
  current_status: ShipmentStatusEnum;
  declared_weight_g: number;
  cod_amount: bigint;
  created_at: Date;
};

export type LabelOrderRow = {
  recipient_name: string;
  recipient_phone: string;
  recipient_address: string;
  recipient_ward: string | null;
  recipient_district: string | null;
  recipient_province: string;
};

export type LabelSenderRow = {
  name: string;
  contact_name: string;
  contact_phone: string;
  address_line: string;
  ward: string | null;
  district: string;
  city: string;
};

function unavailable(field: string, code: string, message: string): never {
  throw new CanonicalApiException(
    409,
    'LABEL_NOT_AVAILABLE',
    'Không thể tạo nhãn cho vận đơn này',
    false,
    undefined,
    [{ field, code, message }]
  );
}

/**
 * D4: refuses a shipment that has no printable label, before any recipient data is read. Every
 * given status must allow a label (fail closed); CANCELLED wins over DRAFT when both appear.
 */
export function assertLabelStatus(...statuses: ShipmentStatusEnum[]): void {
  for (const status of ['CANCELLED', 'DRAFT'] as const) {
    const reason = NO_LABEL[status];
    if (reason && statuses.includes(status)) unavailable('status', reason.code, reason.message);
  }
}

/**
 * FEAT-LBL-03 D8: refuses a label the void rule marks VOID (a switched-away or cancelled waybill),
 * before any recipient data is read. A switch keeps its own reason; any other void reads CANCELLED.
 */
export function assertLabelValid(validity: LabelValidity): void {
  if (validity.label_status !== 'VOID') return;
  if (validity.void_reason === 'CARRIER_SWITCHED')
    unavailable(
      'status',
      'CARRIER_SWITCHED',
      'Vận đơn đã chuyển hãng, nhãn cũ không còn dùng được'
    );
  unavailable('status', 'CANCELLED', NO_LABEL.CANCELLED.message);
}

/** D5: a label without its pickup warehouse names no sender and must not be printed. */
export function assertSender<T extends LabelSenderRow>(sender: T | null): T {
  if (!sender)
    return unavailable('warehouse_id', 'MISSING_SENDER', 'Vận đơn chưa gắn kho lấy hàng');
  return sender;
}

/**
 * Money is integer VND. A stored amount outside 0..MAX_SAFE_INTEGER cannot be printed exactly, so
 * the request fails closed with a non-retryable 500 instead of a rounded COD on the parcel.
 */
export function safeVnd(amount: bigint): number {
  if (amount < 0n || amount > BigInt(Number.MAX_SAFE_INTEGER)) {
    // No amount or shipment data in the line: the class of failure is enough to find the row.
    console.error(
      formatStructuredLog({
        level: 'error',
        service: 'api',
        message: 'Shipment label COD amount out of range',
        metadata: { error: 'RangeError' },
      })
    );
    throw new CanonicalApiException(
      500,
      'INTERNAL_ERROR',
      'Số tiền thu hộ của vận đơn không hợp lệ',
      false
    );
  }
  return Number(amount);
}

/**
 * The approved normalized label (D2): what a courier needs to move the parcel. The recipient phone
 * is masked unless the reader holds pii:unmask (D6); the address is printed in full because the
 * parcel cannot be delivered without it.
 */
export function labelView(
  shipment: LabelShipmentRow,
  order: LabelOrderRow,
  sender: LabelSenderRow,
  unmask: boolean
) {
  return {
    shipment_id: shipment.id,
    order_id: shipment.order_id,
    order_code: shipment.order_code,
    carrier_code: shipment.carrier_code,
    tracking_code: shipment.tracking_code,
    status: shipment.current_status,
    source: LABEL_SOURCE,
    barcode: { symbology: BARCODE_SYMBOLOGY, value: shipment.tracking_code },
    sender: {
      name: sender.name,
      contact_name: sender.contact_name,
      phone: sender.contact_phone,
      address_line: sender.address_line,
      ward: sender.ward,
      district: sender.district,
      province: sender.city,
    },
    recipient: {
      name: order.recipient_name,
      phone: unmask ? order.recipient_phone : maskIdentifier(order.recipient_phone),
      phone_masked: !unmask,
      address_line: order.recipient_address,
      ward: order.recipient_ward,
      district: order.recipient_district,
      province: order.recipient_province,
    },
    cod_amount: safeVnd(shipment.cod_amount),
    declared_weight_g: shipment.declared_weight_g,
    shipment_created_at: shipment.created_at.toISOString(),
  };
}
