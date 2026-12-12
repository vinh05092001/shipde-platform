import { record } from './ghn-client';
import type { CarrierAddressIds } from '../carrier-address-mapping/carrier-address-gate';

/** Fee uses carrier identifiers. Create also needs the sender's named address to override ShopId. */
export interface GhnPickupAddress {
  from_address: string;
  from_province_name: string;
  from_ward_name: string;
  from_district_name?: string;
}

const text = (value: unknown): value is string =>
  typeof value === 'string' && !!value.trim() && value.length <= 1024;
const id = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0;

function quotedPickup(fee: Record<string, unknown>, address: unknown) {
  const { from_address, from_province_name, from_district_name, from_ward_name } = record(address);
  if (!text(from_address) || !text(from_ward_name) || !text(from_province_name)) return null;
  const names = { from_address, from_ward_name, from_province_name };
  if (fee.is_new_from_address === true) {
    const fullAddress = [from_address.trim(), from_ward_name, from_province_name].join(', ');
    if (
      from_district_name !== undefined ||
      !id(fee.from_ward_id_v2) ||
      fee.from_address_v2 !== fullAddress
    )
      return null;
    return {
      ...names,
      is_new_from_address: true as const,
      from_ward_id_v2: fee.from_ward_id_v2,
      from_address_v2: fullAddress,
    };
  }
  if (!text(from_district_name) || !id(fee.from_district_id) || !text(fee.from_ward_code))
    return null;
  return {
    ...names,
    from_district_name,
    from_district_id: fee.from_district_id,
    from_ward_code: fee.from_ward_code,
  };
}

export function quotedRoute(feeBody: string, address: unknown, recipient: CarrierAddressIds) {
  const fee = record(JSON.parse(feeBody));
  const pickup = quotedPickup(fee, address);
  if (!pickup) return null;
  // The recipient is mapped again on reclaim. Refuse a changed mapping before any carrier call.
  if (fee.is_new_to_address === true) {
    if (
      recipient.district !== null ||
      !id(fee.to_ward_id_v2) ||
      String(fee.to_ward_id_v2) !== recipient.ward ||
      !text(fee.to_address_v2)
    )
      return null;
    return { ...pickup, to_address_v2: fee.to_address_v2 };
  }
  if (
    !id(fee.to_district_id) ||
    String(fee.to_district_id) !== recipient.district ||
    !text(fee.to_ward_code) ||
    fee.to_ward_code !== recipient.ward
  )
    return null;
  return pickup;
}
