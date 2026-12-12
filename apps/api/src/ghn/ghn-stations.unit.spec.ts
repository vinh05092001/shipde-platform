import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { GHN_STAGING } from '@shipde/config';
import { CanonicalApiException } from '../auth/auth.service';
import { GhnClient } from './ghn-client';

const target = {
  merchant_id: randomUUID(),
  carrier_account_id: randomUUID(),
  carrier_code: 'GHN',
  environment: 'sandbox',
};
const token = randomUUID();
function fixture(data: unknown, status = 200, code_message?: string, message?: string) {
  const calls: URL[] = [];
  const client = new GhnClient(
    GHN_STAGING,
    async () => ({ token, shopId: '42' }),
    async (url, init) => {
      calls.push(new URL(url));
      assert.equal(init.method, 'GET');
      assert.equal(init.redirect, 'error');
      const headers = new Headers(init.headers);
      assert.equal(headers.get('Token'), token);
      assert.equal(headers.get('ShopId'), '42');
      assert.equal(headers.has('captcha'), false);
      return Response.json({ code: status, data, code_message, message }, { status });
    }
  );
  return { stations: client.stations, calls };
}

test('GHN locations preserve carrier evidence, drop invalid rows and exclude contact details', async () => {
  const row = {
    locationId: 3,
    locationName: 'Điểm thử',
    address: 'Địa chỉ thử',
    districtName: 'Quận thử',
    provinceName: 'Tỉnh thử',
    latitude: 0,
    longitude: -180,
    email: 'station@example.invalid',
  };
  const f = fixture([
    row,
    null,
    { ...row, latitude: 91 },
    { ...row, longitude: -181 },
    { ...row, latitude: null },
    { ...row, longitude: '' },
  ]);
  const result = await f.stations.list(target, 7, '0001');
  assert.deepEqual(result.stations, [
    {
      id: 3,
      name: row.locationName,
      address: row.address,
      ward: null,
      district: row.districtName,
      province: row.provinceName,
      lat: 0,
      lng: -180,
    },
  ]);
  assert.equal(result.source, 'GHN station/get');
  assert.equal(new Date(result.fetched_at).toISOString(), result.fetched_at);
  assert.equal(
    f.calls[0].origin + f.calls[0].pathname,
    GHN_STAGING + '/shiip/public-api/v2/station/get'
  );
  assert.deepEqual(Object.fromEntries(f.calls[0].searchParams), {
    district_id: '7',
    ward_code: '0001',
    offset: '0',
    limit: '50',
  });
});

test('even empty successes retain their fetch time for 24 hours per merchant, account, district and ward', async () => {
  const now = Date.now;
  let elapsed = 0;
  try {
    const start = Date.UTC(2026, 11, 11);
    Date.now = () => start + elapsed;
    const f = fixture([]);
    const result = await f.stations.list(target, 7);
    assert.deepEqual(result.stations, []);
    assert.equal(f.calls[0].searchParams.has('ward_code'), false);
    elapsed = 86400000 - 1;
    assert.deepEqual(await f.stations.list(target, 7), result);
    assert.equal(f.calls.length, 1);
    await f.stations.list(target, 7, '0001');
    await f.stations.list(target, 8);
    await f.stations.list({ ...target, carrier_account_id: randomUUID() }, 7);
    await f.stations.list({ ...target, merchant_id: randomUUID() }, 7);
    elapsed++;
    assert.notEqual((await f.stations.list(target, 7)).fetched_at, result.fetched_at);
    assert.equal(f.calls.length, 6);
  } finally {
    Date.now = now;
  }
});

test('permission, verbatim refusals and upstream failures stay distinct and are never cached or retried', async () => {
  for (const [data, upstream, reason, message, status, code] of [
    [null, 422, 'SECURITY_CHECK_FAILED', 'refused', 422, 'CARRIER_STATION_PERMISSION_REQUIRED'],
    [null, 400, 'STATION_INVALID', 'Bưu cục không hợp lệ', 400, 'CARRIER_REJECTED'],
    [null, 400, 'USER_ERR_COMMON', 'Sai quận', 400, 'CARRIER_REJECTED'],
    [null, 500, 'SERVER_ERROR_COMMON', undefined, 503, 'CARRIER_UNAVAILABLE'],
    [{}, 200, undefined, undefined, 503, 'CARRIER_UNAVAILABLE'],
    [null, 400, 'STATION_INVALID', token, 503, 'CARRIER_UNAVAILABLE'],
  ] as const) {
    const f = fixture(data, upstream, reason, message);
    for (let i = 0; i < 2; i++) {
      await assert.rejects(f.stations.list(target, 7), (e) => {
        assert.ok(e instanceof CanonicalApiException);
        assert.equal(e.getStatus(), status);
        assert.equal(e.code, code);
        if (status === 400) {
          const body = e.getResponse() as { error: { message: string } };
          assert.equal(body.error.message, message);
        }
        return true;
      });
    }
    assert.equal(f.calls.length, 2);
  }
});
