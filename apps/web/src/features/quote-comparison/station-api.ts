import { BROWSER_API, sessionFetch } from '@/lib/session-transport';
import { resolveCarrierAddress } from '@/features/carrier-address-mappings/carrier-address-mappings-api';
import type { WarehouseOption } from '@/features/orders/source-order/api';
import { stationResponse, type StationState } from './stations';

export async function fetchStations(
  token: string,
  account: string,
  origin: WarehouseOption['canonical_address'],
  signal: AbortSignal
): Promise<StationState> {
  if (!origin?.district_code || !origin.ward_code) return { kind: 'unmapped' };
  const result = await resolveCarrierAddress(
    token,
    {
      carrierCode: 'GHN',
      provinceCode: origin.province_code,
      districtCode: origin.district_code,
      wardCode: origin.ward_code,
    },
    signal
  );
  if (!result.ok) {
    if (result.kind === 'unauthorized')
      return { kind: 'unauthorized', correlationId: result.correlationId };
    return { kind: result.kind === 'forbidden' ? 'forbidden' : 'outage' };
  }
  const { status, carrier_code, province, district, ward } = result.data;
  if (
    status !== 'MAPPED' ||
    carrier_code !== 'GHN' ||
    province.canonical_code !== origin.province_code ||
    district?.canonical_code !== origin.district_code ||
    ward?.canonical_code !== origin.ward_code ||
    !district.carrier_identifier ||
    !/^\d+$/.test(district.carrier_identifier) ||
    Number(district.carrier_identifier) < 1 ||
    Number(district.carrier_identifier) > 2147483647 ||
    !ward.carrier_identifier
  )
    return { kind: 'unmapped' };
  const query = new URLSearchParams({
    district_id: String(Number(district.carrier_identifier)),
    ward_code: ward.carrier_identifier,
  });
  const response = await sessionFetch(
    `${BROWSER_API}/api/v1/carrier-accounts/${encodeURIComponent(account)}/stations?${query}`,
    {
      headers: { Authorization: 'Bearer ' + token },
      cache: 'no-store',
      signal,
    }
  );
  if (response.status === 401)
    return { kind: 'unauthorized', correlationId: response.headers.get('x-correlation-id') };
  if (response.status === 403) return { kind: 'forbidden' };
  return stationResponse(response.status, await response.json().catch(() => null));
}
