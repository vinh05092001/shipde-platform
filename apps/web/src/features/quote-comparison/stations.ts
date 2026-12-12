import { isObject } from '@/features/cod-ledger/cod-ledger-api';
import { parseStrictDateTimeMs } from '@/features/live-quotes/normalized-quote';

export type Point = { lat: number; lng: number };
export function pin(lat: unknown, lng: unknown): Point | null {
  return typeof lat === 'number' &&
    Math.abs(lat) <= 90 &&
    typeof lng === 'number' &&
    Math.abs(lng) <= 180
    ? { lat, lng }
    : null;
}
export function distanceKm(a: Point, b: Point) {
  const rad = Math.PI / 180;
  const h =
    Math.sin(((b.lat - a.lat) * rad) / 2) ** 2 +
    Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(((b.lng - a.lng) * rad) / 2) ** 2;
  return 2 * 6371.0088 * Math.asin(Math.sqrt(Math.min(1, h)));
}
interface Station {
  id: number;
  name: string | null;
  address: string | null;
  point: Point | null;
}
export function rankStations(stations: Station[], origin: Point | null) {
  const rows = stations.map((s) => ({
    ...s,
    km: origin && s.point ? distanceKm(origin, s.point) : null,
  }));
  return origin ? rows.sort((a, b) => (a.km ?? Infinity) - (b.km ?? Infinity)) : rows;
}
export function decodeStations(body: unknown) {
  if (
    !isObject(body) ||
    body.source !== 'GHN station/get' ||
    typeof body.fetched_at !== 'string' ||
    parseStrictDateTimeMs(body.fetched_at) === null ||
    !Array.isArray(body.stations) ||
    body.stations.length > 50
  )
    return null;
  const stations: Station[] = [];
  for (const row of body.stations) {
    if (
      !isObject(row) ||
      typeof row.id !== 'number' ||
      !Number.isSafeInteger(row.id) ||
      row.id < 1 ||
      (row.name != null && typeof row.name !== 'string') ||
      (row.address != null && typeof row.address !== 'string')
    )
      return null;
    stations.push({
      id: row.id,
      name: row.name?.trim() || null,
      address: row.address?.trim() || null,
      point: pin(row.lat, row.lng),
    });
  }
  return { stations, source: body.source, fetched_at: body.fetched_at };
}
export type StationState =
  | { kind: 'list'; data: NonNullable<ReturnType<typeof decodeStations>> }
  | { kind: 'refused'; message: string }
  | { kind: 'permission'; message?: string }
  | { kind: 'loading' | 'forbidden' | 'unmapped' | 'outage' | 'disabled' }
  | { kind: 'unauthorized'; correlationId: string | null };

export function stationResponse(status: number, body: unknown): StationState {
  if (status === 403) return { kind: 'forbidden' };
  const error = isObject(body) && isObject(body.error) ? body.error : null;
  if (status === 503 && error?.code === 'STATION_LOOKUP_DISABLED') return { kind: 'disabled' };
  if (status === 422 && error?.code === 'CARRIER_STATION_PERMISSION_REQUIRED')
    return {
      kind: 'permission',
      message: typeof error.message === 'string' ? error.message : undefined,
    };
  if (status === 400 && error?.code === 'CARRIER_REJECTED' && typeof error.message === 'string')
    return { kind: 'refused', message: error.message };
  const data = status === 200 ? decodeStations(body) : null;
  return data ? { kind: 'list', data } : { kind: 'outage' };
}
