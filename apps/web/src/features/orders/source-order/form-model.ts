import type { SourceOrderCreateInput, SourceOrderInput } from '@shipde/contracts';
import type { AddressDraft, AddressResolution } from '../../addresses/address-state';

export const FEE_PAYER_LABELS = {
  SHOP: 'Shop trả phí',
  RECIPIENT: 'Người nhận trả phí',
  OTHER: 'Bên khác trả phí',
} as const;

export interface ItemDraft {
  name: string;
  sku: string;
  quantity: string;
}
export const MAX_ITEMS = 50;
export const emptyItem = (): ItemDraft => ({ name: '', sku: '', quantity: '1' });

/**
 * Everything the user typed, as typed, keyed by the API field path (`recipient.phone`,
 * `parcels[0].weight_gram`). Server field errors use the same paths, so they mark the same input,
 * and a failed save never replaces a value (SCR-ORD-02).
 */
export type DraftValues = Record<string, string>;
export type FieldErrors = Record<string, string>;

/** The sender warehouse options the form needs to choose a preselection. */
interface SenderWarehouse {
  id: string;
  is_default: boolean;
}

/**
 * The preselected sender warehouse: the user's profile default when it is listed (FEAT-PRO-01
 * operational default), else the shop default, else the first one.
 */
export function pickSenderWarehouse<T extends SenderWarehouse>(
  warehouses: readonly T[],
  preferredId?: string | null
): T | undefined {
  return (
    (preferredId ? warehouses.find((w) => w.id === preferredId) : undefined) ??
    warehouses.find((w) => w.is_default) ??
    warehouses[0]
  );
}

export const initialValues = (warehouseId: string, defaultFeePayer?: unknown): DraftValues => ({
  warehouse_id: warehouseId,
  ...(typeof defaultFeePayer === 'string' &&
    Object.hasOwn(FEE_PAYER_LABELS, defaultFeePayer) && { fee_payer: defaultFeePayer }),
  'parcels[0].declared_value_vnd': '0',
  expected_cod_vnd: '0',
});

export interface TextSpec {
  path: string;
  label: string;
  hint?: string;
  inputMode?: 'numeric' | 'tel';
  wide?: boolean;
}
const numeric = (path: string, label: string): TextSpec => ({ path, label, inputMode: 'numeric' });

export const RECIPIENT: TextSpec[] = [
  { path: 'recipient.name', label: 'Tên người nhận' },
  { path: 'recipient.phone', label: 'Số điện thoại', inputMode: 'tel' },
  {
    path: 'address.line1',
    label: 'Số nhà, đường',
    wide: true,
  },
];
export const PARCEL: TextSpec[] = [
  numeric('parcels[0].weight_gram', 'Khối lượng (gram)'),
  numeric('parcels[0].declared_value_vnd', 'Khai giá (VND)'),
  numeric('parcels[0].length_cm', 'Dài (cm)'),
  numeric('parcels[0].width_cm', 'Rộng (cm)'),
  numeric('parcels[0].height_cm', 'Cao (cm)'),
];
export const COD = numeric('expected_cod_vnd', 'COD (VND)');

/**
 * Whole numbers only. A dot, comma or space is a thousand separator only between full groups of
 * three digits, used the same way throughout (`450.000`, `1,000,000`), so `12,5` or `1.5` is
 * rejected instead of read as 125 or 15.
 */
const GROUPED = /^\d{1,3}(?:([.,\s])\d{3})(?:\1\d{3})*$/;
export function whole(value: string): number | null {
  const typed = value.trim();
  if (!/^\d+$/.test(typed) && !GROUPED.test(typed)) return null;
  const parsed = Number(typed.replace(/\D/g, ''));
  return Number.isSafeInteger(parsed) ? parsed : null;
}

/**
 * Builds the API body. Only blanks and non-numbers are caught here; every other rule (phone format,
 * ranges, partial dimensions, scope, duplicate code) is the API's and comes back as field errors.
 */
export function buildInput(
  values: DraftValues,
  items: ItemDraft[],
  { draft, resolution }: { draft: AddressDraft; resolution: AddressResolution }
) {
  const errors: FieldErrors = Object.create(null);
  const raw = (path: string) => (Object.hasOwn(values, path) ? values[path] : '');
  const need = (path: string, value = raw(path)) => {
    if (!value.trim()) errors[path] = 'Bắt buộc nhập';
    return value;
  };
  const integer = (path: string, value = raw(path), required = true) => {
    if (!value.trim()) {
      if (required) errors[path] = 'Bắt buộc nhập';
      return undefined;
    }
    const parsed = whole(value);
    if (parsed === null) errors[path] = 'Nhập số nguyên không âm';
    return parsed ?? undefined;
  };
  const dimensions: Record<string, number> = {};
  for (const key of ['length_cm', 'width_cm', 'height_cm']) {
    const value = integer(`parcels[0].${key}`, undefined, false);
    if (value !== undefined) dimensions[key] = value;
  }
  const payer = (['SHOP', 'RECIPIENT', 'OTHER'] as const).find((key) => key === raw('fee_payer'));
  if (!payer) errors.fee_payer = 'Chọn bên trả phí';
  const acknowledged = raw('prohibited_goods_acknowledged') === 'true';
  if (!acknowledged)
    errors.prohibited_goods_acknowledged = 'Cần xác nhận hàng gửi trước khi lưu đơn.';
  if (resolution.status === 'NEEDS_CHOICE')
    errors['address.canonical'] = 'Chọn và xác nhận một địa chỉ trong danh sách trước khi lưu đơn.';
  const input: SourceOrderInput = {
    source_order_code: need('source_order_code'),
    warehouse_id: need('warehouse_id'),
    recipient: { name: need('recipient.name'), phone: need('recipient.phone') },
    address: {
      line1: need('address.line1'),
      ward: need('address.ward', draft.ward),
      district: need('address.district', draft.district),
      province: need('address.province', draft.province),
      ...(resolution.status === 'CONFIRMED' && {
        canonical: {
          reference_version: resolution.reference_version,
          province_code: resolution.candidate.province.code,
          district_code: resolution.candidate.district?.code ?? null,
          ward_code: resolution.candidate.ward?.code ?? null,
        },
      }),
    },
    items: items.map((item, i) => ({
      name: need(`items[${i}].name`, item.name),
      sku: item.sku.trim() ? item.sku : null,
      quantity: integer(`items[${i}].quantity`, item.quantity) ?? 0,
    })),
    parcels: [
      {
        weight_gram: integer('parcels[0].weight_gram') ?? 0,
        ...dimensions,
        declared_value_vnd: integer('parcels[0].declared_value_vnd') ?? 0,
      },
    ],
    expected_cod_vnd: integer('expected_cod_vnd') ?? 0,
    fee_payer: payer ?? 'SHOP',
    note: raw('note').trim() ? raw('note') : null,
  };
  const createInput: SourceOrderCreateInput | null =
    acknowledged && !Object.keys(errors).length
      ? { ...input, prohibited_goods_acknowledged: acknowledged }
      : null;
  return { input: createInput, errors };
}

export const formatVnd = (amount: number) => `${amount.toLocaleString('vi-VN')} ₫`;
