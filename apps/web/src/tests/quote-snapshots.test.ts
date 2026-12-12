import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  decodeSelectedQuote,
  decodeQuoteSnapshot,
} from '../features/quote-snapshots/quote-snapshots-api';

const SNAPSHOT_ID = '11111111-1111-4111-8111-111111111111';
const ORDER_ID = '22222222-2222-4222-8222-222222222222';
const ACCOUNT_ID = '33333333-3333-4333-8333-333333333333';
const ACTOR_ID = '44444444-4444-4444-8444-444444444444';
const REQ_SHA = 'a'.repeat(64);
const RES_SHA = 'b'.repeat(64);

function sampleSnapshot(overrides: Record<string, unknown> = {}) {
  return {
    id: SNAPSHOT_ID,
    order_id: ORDER_ID,
    carrier_account_id: ACCOUNT_ID,
    carrier_code: 'GHN',
    service_code: 'STANDARD',
    request: { body: null, sha256: REQ_SHA },
    response: { body: null, sha256: RES_SHA },
    normalized: { total_payable_vnd: 28000, state: 'AVAILABLE' },
    total_payable_vnd: 28000,
    fee_catalog_revision: '2026.12',
    adapter_version: 'ghn-v2.1',
    received_at: '2026-12-05T10:00:00.000Z',
    expires_at: '2026-12-05T10:30:00.000Z',
    expiry_source: 'PROVIDER',
    captured_by: ACTOR_ID,
    captured_at: '2026-12-05T10:00:02.000Z',
    integrity: 'VERIFIED',
    ...overrides,
  };
}

describe('quote-snapshots-api', () => {
  it('decodes VERIFIED masked snapshot and MISMATCH unmasked snapshot', () => {
    const masked = decodeQuoteSnapshot(sampleSnapshot());
    assert.equal(masked.integrity, 'VERIFIED');
    assert.equal(masked.request.body, null);

    const mismatch = decodeQuoteSnapshot(
      sampleSnapshot({
        integrity: 'MISMATCH',
        request: { body: '{"weight":1000}', sha256: REQ_SHA },
        response: { body: '{"fee":28000}', sha256: RES_SHA },
      })
    );
    assert.equal(mismatch.integrity, 'MISMATCH');
    assert.equal(mismatch.request.body, '{"weight":1000}');
  });

  it('confirms only the selected order, account and service with verified carrier evidence', () => {
    const read = (overrides: Record<string, unknown>) =>
      decodeSelectedQuote(sampleSnapshot(overrides), ORDER_ID, ACCOUNT_ID, 'GHN', 'STANDARD');
    assert.equal(
      read({ leadtime_received_at: '2026-12-05T10:00:01Z' }).leadtime_received_at,
      '2026-12-05T10:00:01Z'
    );
    for (const mismatch of [
      { order_id: ACTOR_ID },
      { carrier_account_id: ACTOR_ID },
      { service_code: 'GHN_23' },
      { integrity: 'MISMATCH' },
      { received_at: 'invalid' },
    ])
      assert.throws(() => read(mismatch));
  });
  it('rejects bad SHA-256 digest, negative payable amount, invalid integrity, and extra keys', () => {
    assert.throws(() =>
      decodeQuoteSnapshot(sampleSnapshot({ request: { body: null, sha256: 'bad' } }))
    );
    assert.throws(() => decodeQuoteSnapshot(sampleSnapshot({ total_payable_vnd: -1 })));
    assert.throws(() => decodeQuoteSnapshot(sampleSnapshot({ integrity: 'UNKNOWN' })));
    assert.throws(() => decodeQuoteSnapshot(sampleSnapshot({ secret_token: 'abc' })));
  });
});
