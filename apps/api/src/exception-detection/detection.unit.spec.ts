import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { detect, type BasisEvent } from './detection-rules';
import { hasBody, rewriteDetectionPath } from './detection-guards';

const HOUR = 3600 * 1000;
const NOW = new Date('2026-12-03T10:00:00Z');

function basis(status: BasisEvent['normalized_status'], hoursAgo: number): BasisEvent {
  return {
    normalized_status: status,
    raw_status: `raw-${status}`,
    occurred_at: new Date(NOW.getTime() - hoursAgo * HOUR),
  };
}

test('AC-EXC-01-01 PICKING for 24 hours opens PICKUP_DELAY due occurred_at + 30 hours', () => {
  const event = basis('PICKING', 24);
  assert.deepEqual(detect(event, NOW), {
    type: 'PICKUP_DELAY',
    deadline_at: new Date(event.occurred_at.getTime() + 30 * HOUR),
  });
  assert.equal(detect(basis('PICKING', 23.99), NOW), null);
});

test('AC-EXC-01-02 IN_TRANSIT for 48 hours opens STUCK_IN_TRANSIT due occurred_at + 96 hours', () => {
  const event = basis('IN_TRANSIT', 50);
  assert.deepEqual(detect(event, NOW), {
    type: 'STUCK_IN_TRANSIT',
    deadline_at: new Date(event.occurred_at.getTime() + 96 * HOUR),
  });
  assert.equal(detect(basis('IN_TRANSIT', 47), NOW), null);
});

test('AC-EXC-01-03 the deadline depends on the carrier time only, not on when detection ran', () => {
  const event = basis('PICKING', 40);
  const early = detect(event, new Date(NOW.getTime() - 10 * HOUR));
  const late = detect(event, new Date(NOW.getTime() + 500 * HOUR));
  assert.ok(early && late);
  assert.equal(early.deadline_at.getTime(), late.deadline_at.getTime());
});

test('AC-EXC-01-03 no event, other states and a future carrier time detect nothing', () => {
  assert.equal(detect(undefined, NOW), null);
  for (const status of ['DELIVERED', 'OUT_FOR_DELIVERY', 'RETURNING', 'CANCELLED'] as const)
    assert.equal(detect(basis(status, 1000), NOW), null);
  assert.equal(detect(basis('PICKING', -100), NOW), null);
  // Inherited names never select a rule.
  const odd = { ...basis('PICKING', 100), normalized_status: 'constructor' } as never;
  assert.equal(detect(odd, NOW), null);
});

test('AC-EXC-01-05 an undecodable id is rewritten; only a real body is refused', () => {
  assert.equal(
    rewriteDetectionPath('/api/v1/shipments/%FF/exception-detection'),
    '/api/v1/shipments/invalid/exception-detection'
  );
  const ok = '/api/v1/shipments/0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c0c/exception-detection';
  assert.equal(rewriteDetectionPath(ok), ok);
  assert.equal(
    rewriteDetectionPath('/api/v1/shipments/%FF/tracking'),
    '/api/v1/shipments/%FF/tracking'
  );
  assert.equal(hasBody({}), false);
  assert.equal(hasBody({ 'content-length': '0' }), false);
  assert.equal(hasBody({ 'content-length': '00' }), false);
  assert.equal(hasBody({ 'content-length': '2' }), true);
  assert.equal(hasBody({ 'content-length': '0x1' }), true);
  assert.equal(hasBody({ 'transfer-encoding': 'chunked' }), true);
});

test('only a version-proven failed delivery opens immediately, due at carrier time + 12 hours', () => {
  const event = { ...basis('IN_TRANSIT', 1), raw_status: 'delivery_fail' };
  assert.equal(detect(event, NOW), null);
  assert.deepEqual(detect(event, NOW, true), {
    type: 'DELIVERY_FAIL',
    deadline_at: new Date(event.occurred_at.getTime() + 12 * HOUR),
  });
  assert.equal(detect(basis('IN_TRANSIT', -0.1), NOW, true), null);
});
