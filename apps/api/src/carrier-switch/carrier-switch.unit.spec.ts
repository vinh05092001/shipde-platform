import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { accountOutcome, switchDecision, switchStage } from './carrier-switch-plan';
import { hasBody, rewriteSwitchPath } from './carrier-switch-route-guard';

test('AC-SHP-07-01: the switch is open only while every known status is before pickup', () => {
  assert.equal(switchStage(['DRAFT', 'DRAFT'], false), 'BEFORE_PICKUP');
  assert.equal(switchStage(['PICKING', 'PICKING'], false), 'BEFORE_PICKUP');
  assert.equal(switchStage(['DRAFT', 'PICKING'], false), 'BEFORE_PICKUP');
  // A stored PICKING row with a later in-transit scan is past pickup, and the reverse too.
  assert.equal(switchStage(['PICKING', 'IN_TRANSIT'], false), 'AFTER_PICKUP');
  assert.equal(switchStage(['IN_TRANSIT', 'PICKING'], false), 'AFTER_PICKUP');
  for (const s of ['OUT_FOR_DELIVERY', 'RETURNING'] as const)
    assert.equal(switchStage([s, s], false), 'AFTER_PICKUP');
  for (const s of ['DELIVERED', 'RETURNED', 'CANCELLED', 'LOST', 'DAMAGED'] as const) {
    assert.equal(switchStage([s, s], false), 'CLOSED');
    assert.equal(switchStage(['PICKING', s], false), 'CLOSED');
  }
  assert.equal(switchStage([], false), 'AFTER_PICKUP');
});

test('AC-SHP-07-01: a parcel recorded as handed over is past pickup whatever its status', () => {
  // FEAT-PUP-02 records the handover without moving the status or adding an event.
  assert.equal(switchStage(['DRAFT', 'DRAFT'], true), 'AFTER_PICKUP');
  assert.equal(switchStage(['PICKING', 'PICKING'], true), 'AFTER_PICKUP');
  assert.equal(switchStage(['IN_TRANSIT', 'IN_TRANSIT'], true), 'AFTER_PICKUP');
  // A final status still closes the shipment.
  assert.equal(switchStage(['DRAFT', 'CANCELLED'], true), 'CLOSED');
  assert.equal(switchStage(['DELIVERED', 'DELIVERED'], true), 'CLOSED');
});

test('AC-SHP-07-02: after pickup or closed is never switchable; scope and accounts follow', () => {
  const ready = [{ outcome: 'READY' as const }];
  const none = [{ outcome: 'CARRIER_UNSUPPORTED' as const }];
  assert.deepEqual(switchDecision('CLOSED', true, ready), {
    switchable: false,
    blocked_reason: 'SHIPMENT_CLOSED',
  });
  assert.deepEqual(switchDecision('AFTER_PICKUP', true, ready), {
    switchable: false,
    blocked_reason: 'AFTER_PICKUP',
  });
  assert.deepEqual(switchDecision('BEFORE_PICKUP', false, ready), {
    switchable: false,
    blocked_reason: 'SCOPE_READ_ONLY',
  });
  assert.deepEqual(switchDecision('BEFORE_PICKUP', true, none), {
    switchable: false,
    blocked_reason: 'NO_USABLE_ACCOUNT',
  });
  assert.deepEqual(switchDecision('BEFORE_PICKUP', true, []), {
    switchable: false,
    blocked_reason: 'NO_USABLE_ACCOUNT',
  });
  assert.deepEqual(switchDecision('BEFORE_PICKUP', true, [...none, ...ready]), {
    switchable: true,
    blocked_reason: null,
  });
});

test('AC-SHP-07-03: each target account carries the create gate outcome', () => {
  assert.equal(accountOutcome(false, null), 'ACCOUNT_NOT_USABLE');
  assert.equal(accountOutcome(false, 'CARRIER_UNAVAILABLE'), 'ACCOUNT_NOT_USABLE');
  assert.equal(accountOutcome(true, 'CARRIER_UNSUPPORTED'), 'CARRIER_UNSUPPORTED');
  assert.equal(accountOutcome(true, 'CARRIER_UNAVAILABLE'), 'CARRIER_UNAVAILABLE');
  assert.equal(accountOutcome(true, null), 'READY');
});

test('AC-SHP-07-05: an undecodable id is rewritten; a GET body is detected', () => {
  const route = '/api/v1/shipments/%FF/carrier-switch';
  assert.equal(rewriteSwitchPath(route), '/api/v1/shipments/invalid/carrier-switch');
  assert.equal(
    rewriteSwitchPath('http://h/API/v1/shipments/%E0%A4%A/carrier-switch/?x=1'),
    'http://h/API/v1/shipments/invalid/carrier-switch/?x=1'
  );
  const ok = '/api/v1/shipments/00000000-0000-4000-8000-000000000001/carrier-switch';
  assert.equal(rewriteSwitchPath(ok), ok);
  assert.equal(
    rewriteSwitchPath('/api/v1/shipments/%FF/tracking'),
    '/api/v1/shipments/%FF/tracking'
  );
  assert.equal(hasBody({}), false);
  assert.equal(hasBody({ 'content-length': '0' }), false);
  assert.equal(hasBody({ 'content-length': '00' }), false);
  assert.equal(hasBody({ 'content-length': '2' }), true);
  assert.equal(hasBody({ 'content-length': 'x' }), true);
  assert.equal(hasBody({ 'transfer-encoding': 'chunked' }), true);
});
