import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  decodeVersionBody,
  isRateVersion,
  versionIdOf,
} from '@/features/rate-versions/rate-versions-api';
import { stored } from './rate-versions-fixture';

// FEAT-RATE-03 Slice B1 (D10): the opened version is decoded strictly; the id form sends only a UUID.

test('AC-RATE-03-07: a stored version decodes; any other shape is no data', () => {
  assert.equal(isRateVersion(stored), true);
  assert.deepEqual(decodeVersionBody({ data: stored, meta: { correlation_id: 'c1' } }), stored);
  const bad: [string, unknown][] = [
    ['extra key', { ...stored, merchant_id: 'x' }],
    ['unknown status', { ...stored, status: 'ACTIVE' }],
    ['lower-case service', { ...stored, service_code: 'ghn_standard' }],
    ['non-UUID account', { ...stored, carrier_account_id: 'acc-1' }],
    ['impossible date', { ...stored, effective_from: '2026-02-30' }],
    ['bad timestamp', { ...stored, created_at: '2026-12-02 03:00' }],
    ['no zones', { ...stored, zones: [] }],
    ['six zones', { ...stored, zones: Array(6).fill({}) }],
    ['divisor out of range', { ...stored, volumetric_divisor: 999 }],
    ['unknown rounding', { ...stored, vat_rounding: 'BANKERS' }],
    ['numeric note', { ...stored, review_note: 5 }],
  ];
  for (const [name, data] of bad) assert.equal(isRateVersion(data), false, name);
  const { review_note: _, ...missing } = stored;
  assert.equal(isRateVersion(missing), false, 'missing key');
  assert.equal(decodeVersionBody({ data: stored, meta: { correlation_id: '' } }), null);
  assert.equal(decodeVersionBody({ data: stored }), null);
});

test('AC-RATE-03-07: only a UUID opens a version', () => {
  assert.equal(versionIdOf(`  ${stored.id}  `), stored.id);
  assert.equal(versionIdOf(stored.id.toUpperCase()), stored.id);
  for (const input of ['', 'abc', '%FF', `${stored.id}/approve`, '../x'])
    assert.equal(versionIdOf(input), null, input);
});
