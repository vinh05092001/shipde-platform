import type { Order } from '@prisma/client';
import type { ManualOrderInput } from './order-input';

type Item = { name: string; sku: string | null; quantity: number };
type Stored = Pick<
  Order,
  | 'order_code'
  | 'warehouse_id'
  | 'branch_id'
  | 'recipient_name'
  | 'recipient_phone'
  | 'recipient_address'
  | 'recipient_province'
  | 'recipient_district'
  | 'recipient_ward'
  | 'recipient_address_reference'
  | 'recipient_province_code'
  | 'recipient_district_code'
  | 'recipient_ward_code'
  | 'declared_weight_g'
  | 'dimensions'
  | 'item_value'
  | 'cod_amount'
  | 'fee_payer'
  | 'note'
  | 'version'
> & { items: Item[] };

/** jsonb reorders keys, so dimensions compare as a [length, width, height] tuple. */
function dimensions(o: Stored) {
  const d = o.dimensions as Record<string, unknown> | null;
  return d && typeof d === 'object' ? [d.length, d.width, d.height] : null;
}

/** Contract field name → how to read it from a stored order. Recipient values are compared, never kept. */
const COMPARED: Record<string, (o: Stored) => unknown> = {
  source_order_code: (o) => o.order_code,
  warehouse_id: (o) => o.warehouse_id,
  branch_id: (o) => o.branch_id,
  'recipient.name': (o) => o.recipient_name,
  'recipient.phone': (o) => o.recipient_phone,
  'address.line1': (o) => o.recipient_address,
  'address.province': (o) => o.recipient_province,
  'address.district': (o) => o.recipient_district,
  'address.ward': (o) => o.recipient_ward,
  'address.canonical': (o) => [
    o.recipient_address_reference,
    o.recipient_province_code,
    o.recipient_district_code,
    o.recipient_ward_code,
  ],
  items: (o) => o.items.map(({ name, sku, quantity }) => [name, sku, quantity]),
  parcels: (o) => [o.declared_weight_g, dimensions(o), String(o.item_value ?? 0)],
  expected_cod_vnd: (o) => String(o.cod_amount),
  fee_payer: (o) => o.fee_payer,
  note: (o) => o.note,
};

/** Order facts only: no recipient name, phone, address or note ever enters the audit row (D6). */
function facts(o: Stored) {
  return {
    source_order_code: o.order_code,
    warehouse_id: o.warehouse_id,
    branch_id: o.branch_id,
    item_count: o.items.length,
    weight_gram: o.declared_weight_g,
    declared_value_vnd: Number(o.item_value ?? 0),
    expected_cod_vnd: Number(o.cod_amount),
    fee_payer: o.fee_payer,
    version: o.version,
  };
}

/**
 * The stored shape an edit leaves behind, for comparison with the order before it. `fields` is the
 * `orderFields` result (Prisma.DbNull stands for absent dimensions and compares as null).
 */
export function editedOrder(
  fields: Record<string, unknown>,
  input: ManualOrderInput,
  version: number
): Stored {
  const dims = fields.dimensions;
  return {
    ...(fields as Omit<Stored, 'items' | 'version' | 'dimensions'>),
    dimensions:
      dims && typeof dims === 'object' && 'length' in dims ? (dims as Order['dimensions']) : null,
    items: input.items.map(({ name, sku, quantity }) => ({ name, sku, quantity })),
    version,
  };
}

/** D28: the masked before/after of one edit and the names of every field it changed. */
export function editAudit(before: Stored, after: Stored) {
  const changed = Object.keys(COMPARED).filter(
    (field) =>
      JSON.stringify(COMPARED[field]?.(before)) !== JSON.stringify(COMPARED[field]?.(after))
  );
  return { before: facts(before), after: facts(after), changed };
}
