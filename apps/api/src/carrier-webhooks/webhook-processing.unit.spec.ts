import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateConfig } from '@shipde/config';
import { parseWebhook } from './webhook-payload';
import {
  failureDecision,
  MAX_ATTEMPTS,
  RETRY_CAP_MS,
  retryDelayMs,
} from './webhook-processing-policy';
import { mapScans } from '../tracking-poll/version-mapping';

const time = '2026-01-02T03:04:05Z';
const parse = (carrier: 'GHN' | 'GHTK' | 'JT', value: unknown) =>
  parseWebhook(carrier, Buffer.from(JSON.stringify(value)));

test('GHN and GHTK callbacks preserve occurrence and use the poll mapping version', () => {
  const ghn = parse('GHN', { OrderCode: ' abc ', Status: 'delivering', Time: time });
  const ghtk = parse('GHTK', {
    label_id: ' abC ',
    status_id: 20,
    action_time: '2026-01-02 10:04:05',
  });
  for (const [parsed, raw] of [
    [ghn, 'delivering'],
    [ghtk, '20'],
  ] as const) {
    assert.equal(parsed.kind, 'SCANS');
    assert.equal(parsed.trackingCode, 'ABC');
    assert.deepEqual(parsed.events, [{ raw_status: raw, occurred_at: new Date(time) }]);
  }
  assert.equal(ghtk.kind, 'SCANS');
  const mapped = mapScans(
    'GHTK',
    [{ version: 'test', effectiveFrom: new Date(0), entries: new Map([['20', 'RETURNING']]) }],
    ghtk.events
  );
  assert.equal(mapped.events[0].normalized_status, 'RETURNING');
});

test('unsupported carriers and malformed callback fields have stable outcomes', () => {
  assert.equal(parse('JT', {}).kind, 'NO_ADAPTER');
  for (const fields of [
    { Status: 42 },
    { Time: '2026-02-30T00:00:00Z' },
    { OrderCode: 'x\u0000y' },
  ]) {
    assert.equal(
      parse('GHN', { OrderCode: 'ABC', Status: 'picked', Time: time, ...fields }).kind,
      'INVALID_PAYLOAD'
    );
  }
  assert.equal(parseWebhook('GHN', Uint8Array.of(255)).kind, 'INVALID_PAYLOAD');
});

test('retry delay doubles up to its cap and the last attempt is terminal', () => {
  assert.deepEqual(failureDecision(0, 'PROCESSING_ERROR'), {
    status: 'FAILED',
    attempts: 1,
    delayMs: 30000,
  });
  assert.equal(retryDelayMs(2), 60000);
  assert.equal(retryDelayMs(100), RETRY_CAP_MS);
  assert.deepEqual(failureDecision(MAX_ATTEMPTS - 1, 'SHIPMENT_NOT_FOUND'), {
    status: 'DEAD_LETTER',
    attempts: MAX_ATTEMPTS,
  });
  assert.equal(failureDecision(0, 'INVALID_PAYLOAD').status, 'DEAD_LETTER');
});

test('terminal body retention defaults to 30 days and accepts only whole days in range', () => {
  const env = {
    NODE_ENV: 'test',
    DATABASE_URL: 'postgresql://localhost/fixture',
    S3_ACCESS_KEY: 'fixture',
    S3_SECRET_KEY: 'fixture',
  };
  assert.equal(validateConfig(env).CARRIER_WEBHOOK_RETENTION_DAYS, 30);
  assert.equal(
    validateConfig({ ...env, CARRIER_WEBHOOK_RETENTION_DAYS: '2' }).CARRIER_WEBHOOK_RETENTION_DAYS,
    2
  );
  for (const invalid of ['0', '2.5', '3651']) {
    assert.throws(
      () => validateConfig({ ...env, CARRIER_WEBHOOK_RETENTION_DAYS: invalid }),
      /CARRIER_WEBHOOK_RETENTION_DAYS/
    );
  }
});
