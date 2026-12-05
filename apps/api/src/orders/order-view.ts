import type { Order, OrderItem } from '@prisma/client';
import type { SourceOrder, SourceOrderSummary } from '@shipde/contracts';
import { canonicalView } from '../addresses/canonical-address';
import { maskIdentifier } from '../invitations/invitations.service';
import { FEE_PAYERS } from './order-input';

export const PII_UNMASK = 'pii:unmask';

function dimension(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) ? value : null;
}

/** Response shape for GET /orders/{id} and POST /orders. Money leaves as integer VND numbers. */
export function orderView(order: Order & { items: OrderItem[] }, unmask: boolean): SourceOrder {
  const dims = (order.dimensions ?? {}) as Record<string, unknown>;
  return {
    id: order.id,
    source_system: order.source_type.toUpperCase(),
    source_order_code: order.order_code,
    warehouse_id: order.warehouse_id,
    branch_id: order.branch_id,
    recipient: {
      name: order.recipient_name,
      phone: unmask ? order.recipient_phone : maskIdentifier(order.recipient_phone),
    },
    address: {
      line1: unmask ? order.recipient_address : '***',
      province: order.recipient_province,
      district: order.recipient_district,
      ward: order.recipient_ward,
      canonical: canonicalView({
        reference_version: order.recipient_address_reference,
        province_code: order.recipient_province_code,
        district_code: order.recipient_district_code,
        ward_code: order.recipient_ward_code,
      }),
    },
    items: order.items.map(({ line_no, name, sku, quantity }) => ({
      line_no,
      name,
      sku,
      quantity,
    })),
    parcels: [
      {
        sequence_no: 1,
        weight_gram: order.declared_weight_g,
        length_cm: dimension(dims.length),
        width_cm: dimension(dims.width),
        height_cm: dimension(dims.height),
        declared_value_vnd: Number(order.item_value ?? 0),
      },
    ],
    expected_cod_vnd: Number(order.cod_amount),
    fee_payer: FEE_PAYERS.find((payer) => payer === order.fee_payer) ?? null,
    note: order.note,
    created_by: order.created_by,
    created_at: order.created_at.toISOString(),
    version: order.version,
    pii_masked: !unmask,
    // FEAT-SHP-06 D15: the status a Ship Dễ command last synced to this order; null when none.
    shipping_status: order.shipping_status ?? null,
    shipping_status_at: order.shipping_status_at?.toISOString() ?? null,
  };
}

/** Columns the list reads: no address line, items or parcel. */
export const SUMMARY_SELECT = {
  id: true,
  source_type: true,
  order_code: true,
  warehouse_id: true,
  branch_id: true,
  recipient_name: true,
  recipient_phone: true,
  recipient_province: true,
  recipient_district: true,
  recipient_ward: true,
  cod_amount: true,
  fee_payer: true,
  created_at: true,
} as const;

type SummaryRow = Pick<Order, keyof typeof SUMMARY_SELECT>;

/** One GET /orders row. The address line never leaves in a list; the phone is masked as in the detail. */
export function orderSummary(order: SummaryRow, unmask: boolean): SourceOrderSummary {
  return {
    id: order.id,
    source_system: order.source_type.toUpperCase(),
    source_order_code: order.order_code,
    warehouse_id: order.warehouse_id,
    branch_id: order.branch_id,
    recipient: {
      name: order.recipient_name,
      phone: unmask ? order.recipient_phone : maskIdentifier(order.recipient_phone),
    },
    province: order.recipient_province,
    district: order.recipient_district,
    ward: order.recipient_ward,
    expected_cod_vnd: Number(order.cod_amount),
    fee_payer: FEE_PAYERS.find((payer) => payer === order.fee_payer) ?? null,
    created_at: order.created_at.toISOString(),
    pii_masked: !unmask,
  };
}
