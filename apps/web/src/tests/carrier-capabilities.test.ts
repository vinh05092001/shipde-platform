import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CarrierCapability } from '@shipde/contracts';
import { decodeCapabilities, verificationLabel } from '@/features/carriers/capabilities';

// FEAT-CAR-06 Slice B (AC-CAR-06-08, AC-CAR-06-09): response decoding and the verified rule.
const ACCOUNT = '7d0c1f8e-2a4b-4c6d-8e9f-0a1b2c3d4e5f';
const quote: CarrierCapability = {
  capability: 'QUOTE',
  support: 'SUPPORTED',
  evidence_level: 'VERIFIED_OFFICIAL',
  source: 'CONNECTION_TEST',
  source_ref: 'cmd-1',
  observed_at: '2026-12-01T03:00:00.000Z',
  verified_for_account: true,
};
const catalog: CarrierCapability = {
  capability: 'CANCEL',
  support: 'SUPPORTED',
  evidence_level: 'VERIFIED_OFFICIAL',
  source: 'CATALOG_DEFAULT',
  source_ref: 'CARRIER-CAPABILITY-MATRIX@2026-08-24',
  observed_at: null,
  verified_for_account: false,
};
const row = (capabilities: unknown[]) => ({
  carrier_account_id: ACCOUNT,
  carrier_code: 'GHN',
  alias: 'GHN Kho Q1',
  environment: 'sandbox',
  capabilities,
});
const body = (data: unknown[], meta: object = {}) => ({
  data,
  meta: { correlation_id: 'corr-1', page: 1, page_size: 50, ...meta },
});
const res = (status: number, headers: Record<string, string> = {}) =>
  new Response(null, { status, headers });

test('a well-formed 200 is data; any doubtful answer is an error, never data', () => {
  const ok = decodeCapabilities(res(200), body([row([quote, catalog])]), 1);
  assert.equal(ok.ok, true);
  assert.equal(ok.ok && ok.accounts[0].capabilities.length, 2);

  const doubtful: [string, unknown, number][] = [
    [
      'catalog default claiming verification',
      body([row([{ ...catalog, verified_for_account: true }])]),
      1,
    ],
    [
      'official documentation claiming verification (D10.3)',
      body([row([{ ...quote, source: 'OFFICIAL_DOCUMENTATION', verified_for_account: true }])]),
      1,
    ],
    [
      'unsupported unverified connection test claiming verification (D10.3)',
      body([
        row([
          {
            ...quote,
            support: 'UNSUPPORTED',
            evidence_level: 'UNVERIFIED',
            verified_for_account: true,
          },
        ]),
      ]),
      1,
    ],
    ['empty correlation id', body([row([])], { correlation_id: '' }), 1],
    ['recorded evidence without time', body([row([{ ...quote, observed_at: null }])]), 1],
    ['unknown support value', body([row([{ ...quote, support: 'MAYBE' }])]), 1],
    ['non-uuid account id', body([{ ...row([]), carrier_account_id: 'x' }]), 1],
    ['page echo mismatch', body([row([])]), 2],
    ['more rows than page_size', body([row([]), row([])], { page_size: 1 }), 1],
    ['missing correlation id', { data: [], meta: { page: 1, page_size: 50 } }, 1],
    ['not json', null, 1],
  ];
  for (const [name, payload, page] of doubtful) {
    const result = decodeCapabilities(res(200), payload, page);
    assert.deepEqual(result.ok, false, name);
    assert.equal(!result.ok && result.kind, 'error', name);
    assert.equal(!result.ok && result.status, null, name);
  }
});

test('failures map by status and keep only a safe correlation id', () => {
  const failure = (status: number, id: unknown) =>
    decodeCapabilities(
      res(status),
      { error: { message: 'secret' }, meta: { correlation_id: id } },
      1
    );
  const expect = (kind: string, status: number, correlationId: string | null) => ({
    ok: false,
    kind,
    status,
    correlationId,
  });
  assert.deepEqual(failure(401, 'c-401'), expect('expired', 401, 'c-401'));
  assert.deepEqual(failure(403, 'c-403'), expect('forbidden', 403, 'c-403'));
  assert.deepEqual(failure(400, 'c-400'), expect('rejected', 400, 'c-400'));
  assert.deepEqual(failure(503, 'c-503'), expect('unavailable', 503, 'c-503'));
  assert.deepEqual(failure(500, '<script>'), expect('error', 500, null));
  const header = decodeCapabilities(res(502, { 'x-correlation-id': 'h-1' }), null, 1);
  assert.deepEqual(header, expect('error', 502, 'h-1'));
});

test('only verified_for_account reads as verified; documentation never does', () => {
  assert.equal(verificationLabel(quote).text, 'Đã xác minh cho tài khoản');
  assert.equal(verificationLabel(catalog).text, 'Chỉ theo tài liệu, chưa xác minh');
  const documented = {
    ...quote,
    source: 'OFFICIAL_DOCUMENTATION' as const,
    verified_for_account: false,
  };
  assert.equal(verificationLabel(documented).text, 'Chỉ theo tài liệu, chưa xác minh');
  const unsupported = { ...quote, support: 'UNSUPPORTED' as const, verified_for_account: false };
  assert.equal(verificationLabel(unsupported).text, 'Đã ghi nhận, chưa đủ để xác minh');
});
