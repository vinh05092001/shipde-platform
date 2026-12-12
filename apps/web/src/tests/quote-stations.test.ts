import { randomBytes } from 'node:crypto';
import { decodeStationUiConfig } from '@/features/quote-comparison/station-api';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NextRequest } from 'next/server';
import { proxy } from '../proxy';
import {
  decodeStations,
  pin,
  distanceKm,
  rankStations,
  stationResponse,
} from '../features/quote-comparison/stations';

const station = { id: 1, name: null, address: 'Đường A', lat: 0, lng: 1 };
const data = { source: 'GHN station/get', fetched_at: '2026-12-11T01:00:00Z', stations: [station] };
test('station facts require carrier provenance and a valid fetch time', () => {
  const decoded = decodeStations(data);
  assert.equal(decoded?.stations[0].address, 'Đường A');
  assert.equal(decoded?.stations[0].name, null);
  for (const invalid of [
    { ...data, source: '' },
    { ...data, fetched_at: '2026-02-30T00:00:00Z' },
    { ...data, stations: [{}] },
  ]) {
    assert.equal(decodeStations(invalid), null);
  }
  assert.equal(
    decodeStations({ ...data, stations: [{ ...station, lng: 181 }] })?.stations[0].point,
    null
  );
});
test('haversine and stable nearest-first ordering use only valid pin pairs', () => {
  const origin = pin(0, 0)!;
  assert.equal(distanceKm(origin, origin), 0);
  assert.equal(distanceKm(origin, pin(0, 1)!).toFixed(1), '111.2');
  for (const invalid of [null, NaN, Infinity, '0', 91]) assert.equal(pin(invalid, 0), null);
  const rows = decodeStations({
    ...data,
    stations: [station, { ...station, id: 2, lng: 0 }, { ...station, id: 3, lat: null }],
  })!.stations;
  assert.deepEqual(
    rankStations(rows, null).map((r) => [r.id, r.km]),
    [
      [1, null],
      [2, null],
      [3, null],
    ]
  );
  assert.deepEqual(
    rankStations(rows, origin).map((r) => r.id),
    [2, 1, 3]
  );
});
test('empty, invalid, permission, forbidden, rejected and outage are distinct', () => {
  assert.equal(stationResponse(200, { ...data, stations: [] }).kind, 'list');
  assert.equal(stationResponse(200, {}).kind, 'outage');
  assert.equal(
    stationResponse(422, { error: { code: 'CARRIER_STATION_PERMISSION_REQUIRED' } }).kind,
    'permission'
  );
  assert.equal(stationResponse(422, {}).kind, 'outage');
  assert.equal(stationResponse(403, {}).kind, 'forbidden');
  assert.deepEqual(
    stationResponse(400, { error: { code: 'CARRIER_REJECTED', message: 'Hãng từ chối' } }),
    { kind: 'refused', message: 'Hãng từ chối' }
  );
  assert.equal(stationResponse(503, {}).kind, 'outage');
});

test('production frame policy permits only the Maps embed origin', () => {
  const previous = process.env.NODE_ENV;
  try {
    Object.assign(process.env, { NODE_ENV: 'production' });
    const response = proxy(new NextRequest('https://shop.example/shipping-options/compare'));
    const directives = response.headers.get('content-security-policy')?.split('; ');
    assert.deepEqual(
      directives?.filter((d) => d.startsWith('frame-src ')),
      ['frame-src https://www.google.com']
    );
  } finally {
    Object.assign(process.env, { NODE_ENV: previous });
  }
});

test('station UI config keeps the browser key optional and differentiates disabled from outage', () => {
  const key = randomBytes(25).toString('hex');
  assert.deepEqual(decodeStationUiConfig({ data: { maps_embed_key: key, station_lookup: true } }), {
    maps_embed_key: key,
    station_lookup: true,
  });
  assert.deepEqual(
    decodeStationUiConfig({ data: { maps_embed_key: null, station_lookup: false } }),
    { maps_embed_key: null, station_lookup: false }
  );
  assert.equal(
    decodeStationUiConfig({ data: { maps_embed_key: null, station_lookup: 'false' } }),
    null
  );
  assert.deepEqual(
    decodeStationUiConfig({ data: { maps_embed_key: 12345, station_lookup: false } }),
    { maps_embed_key: null, station_lookup: false }
  );
  assert.deepEqual(stationResponse(503, { error: { code: 'STATION_LOOKUP_DISABLED' } }), {
    kind: 'disabled',
  });
});
