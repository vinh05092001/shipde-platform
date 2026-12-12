import type { CarrierCreateRequest } from '../shipment-create/carrier-create-gateway';
import { ghtkAddress } from './ghtk-address';
import { ghtkTransport } from './ghtk-transport';

/** One packed parcel has one measured weight. Keep item names and counts in its description. */
export function ghtkOrder(r: CarrierCreateRequest) {
  const { pickup, recipient } = r;
  const transport =
    r.service_code === undefined && !r.selected_quote ? null : ghtkTransport(r.service_code);
  const destination = ghtkAddress(r.recipient_address);
  const pickAddress = r.selected_quote ? pickup?.address_line.trim() : pickup?.address_line;
  const address = r.selected_quote
    ? recipient?.recipient_address.trim()
    : recipient?.recipient_address;
  if (
    transport === undefined ||
    !pickup ||
    !recipient ||
    !destination ||
    !pickup.contact_name ||
    !pickup.contact_phone ||
    !pickAddress ||
    !pickup.ward ||
    !pickup.city ||
    !recipient.recipient_name ||
    !recipient.recipient_phone ||
    !address ||
    !recipient.items.length ||
    !Number.isSafeInteger(r.weight_gram) ||
    r.weight_gram <= 0 ||
    !Number.isSafeInteger(r.cod_vnd) ||
    r.cod_vnd < 0 ||
    !Number.isSafeInteger(r.declared_value_vnd) ||
    r.declared_value_vnd < 0 ||
    (r.fee_payer !== 'SHOP' && r.fee_payer !== 'RECIPIENT')
  )
    return null;
  const name = recipient.items.map((item) => item.name + ' × ' + item.quantity).join(', ');
  return {
    products: [{ name, weight: r.weight_gram / 1000, quantity: 1 }],
    order: {
      id: r.client_reference,
      ...(transport && { transport }),
      pick_option: 'cod',
      pick_name: pickup.contact_name,
      pick_tel: pickup.contact_phone,
      pick_address: pickAddress,
      pick_province: pickup.city,
      ...(pickup.district && { pick_district: pickup.district }),
      pick_ward: pickup.ward,
      name: recipient.recipient_name,
      tel: recipient.recipient_phone,
      address,
      province: destination.province,
      ...(destination.district && { district: destination.district }),
      ward: destination.ward,
      hamlet: 'Khác',
      pick_money: r.cod_vnd,
      value: r.declared_value_vnd,
      is_freeship: r.fee_payer === 'SHOP' ? 1 : 0,
      note: r.note ?? '',
    },
  };
}

const routeFields = [
  'pick_province',
  'pick_district',
  'pick_ward',
  'pick_address',
  'province',
  'district',
  'ward',
  'address',
] as const;

export function matchesGhtkFeeRoute(
  feeBody: string | undefined,
  order: NonNullable<ReturnType<typeof ghtkOrder>>['order']
): boolean {
  if (!feeBody) return false;
  try {
    const query: unknown = JSON.parse(feeBody)?.query;
    if (typeof query !== 'string') return false;
    const fee = new URLSearchParams(query);
    return routeFields.every((field) => {
      const values = fee.getAll(field);
      const expected = order[field];
      return expected === undefined
        ? values.length === 0
        : values.length === 1 && values[0] === expected;
    });
  } catch {
    return false;
  }
}
