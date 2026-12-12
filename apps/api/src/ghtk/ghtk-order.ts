import type { CarrierCreateRequest } from '../shipment-create/carrier-create-gateway';
import { ghtkAddress } from './ghtk-address';
import { ghtkTransport } from './ghtk-transport';

/** One packed parcel has one measured weight. Keep item names and counts in its description. */
export function ghtkOrder(r: CarrierCreateRequest) {
  const { pickup, recipient } = r;
  const transport =
    r.service_code === undefined && !r.selected_quote ? null : ghtkTransport(r.service_code);
  const destination = ghtkAddress(r.recipient_address);
  if (
    transport === undefined ||
    !pickup ||
    !recipient ||
    !destination ||
    !pickup.contact_name ||
    !pickup.contact_phone ||
    !pickup.address_line ||
    !pickup.ward ||
    !pickup.city ||
    !recipient.recipient_name ||
    !recipient.recipient_phone ||
    !recipient.recipient_address ||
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
      pick_address: pickup.address_line,
      pick_province: pickup.city,
      ...(pickup.district && { pick_district: pickup.district }),
      pick_ward: pickup.ward,
      name: recipient.recipient_name,
      tel: recipient.recipient_phone,
      address: recipient.recipient_address,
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
