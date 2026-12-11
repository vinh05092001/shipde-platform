import type { CarrierAddressIds } from '../carrier-address-mapping/carrier-address-gate';

/** GHTK mappings contain provider-accepted names, not administrative codes. */
function addressName(raw: string | null) {
  const value = raw?.trim();
  return value && value.length <= 128 && /\p{L}/u.test(value) && !/\p{Cc}/u.test(value)
    ? value
    : null;
}

export function ghtkAddress({ province, district, ward }: CarrierAddressIds) {
  const provinceName = addressName(province);
  const wardName = addressName(ward);
  const districtName = addressName(district);
  if (!provinceName || !wardName || (district !== null && !districtName)) return null;
  return { province: provinceName, district: districtName, ward: wardName };
}
