import { BROWSER_API, sessionFetch } from '@/lib/session-transport';
import { resolveCarrierAddress } from '@/features/carrier-address-mappings/carrier-address-mappings-api';
import type { WarehouseOption } from '@/features/orders/source-order/api';
import { isObject } from '@/features/cod-ledger/cod-ledger-api';
import { stationResponse, type StationState } from './stations';

async function fetchStations(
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

export function decodeStationUiConfig(body: unknown) {
  if (!isObject(body) || !isObject(body.data) || typeof body.data.station_lookup !== 'boolean')
    return null;
  const { maps_embed_key, station_lookup } = body.data;
  return {
    station_lookup,
    maps_embed_key:
      typeof maps_embed_key === 'string' && /^[\x21-\x7e]{5,4096}$/.test(maps_embed_key)
        ? maps_embed_key
        : null,
  };
}

export async function fetchStationUiConfig(token: string, signal: AbortSignal) {
  const response = await sessionFetch(`${BROWSER_API}/api/v1/ui-config`, {
    headers: { Authorization: 'Bearer ' + token },
    cache: 'no-store',
    signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
  }).catch(() => null);
  if (response?.status === 401)
    return {
      kind: 'unauthorized',
      correlationId: response.headers.get('x-correlation-id'),
    } as const;
  if (response?.status === 403) return { kind: 'forbidden' } as const;
  const config = response?.ok
    ? decodeStationUiConfig(await response.json().catch(() => null))
    : null;
  return config ? ({ kind: 'config', config } as const) : ({ kind: 'unmapped' } as const);
}

export async function fetchStationPanel(
  token: string,
  account: string,
  origin: WarehouseOption['canonical_address'],
  signal: AbortSignal
): Promise<{ state: StationState; mapsAvailable?: boolean }> {
  const result = await fetchStationUiConfig(token, signal);
  signal.throwIfAborted();
  if (result.kind !== 'config') return { state: result };
  if (!result.config.station_lookup) return { state: { kind: 'disabled' } };
  const state = await fetchStations(token, account, origin, signal);
  return { state, mapsAvailable: Boolean(result.config.maps_embed_key) };
}
