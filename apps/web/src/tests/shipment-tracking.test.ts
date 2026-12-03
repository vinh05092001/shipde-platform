import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { decodeResponse, isTimestamp } from '@/features/tracking/tracking-api';
import { ageText } from '@/features/tracking/labels';
import {
  beginTrackingSession,
  holdSessionEnd,
  noteAuthToken,
  readSessionEnd,
  reportSessionEnd,
  resetSessionEnd,
} from '@/features/tracking/session-end';

// FEAT-TRK-04 Slice B (AC-TRK-04-06/07): the closed getTracking decoder and the server-clock age.
const SHIPMENT = '00000000-0000-4000-8000-000000000001';
const event = (n: number, extra: object = {}) => ({
  id: `00000000-0000-4000-8000-0000000001${String(n).padStart(2, '0')}`,
  raw_status: 'delivering',
  normalized_status: 'OUT_FOR_DELIVERY',
  occurred_at: '2026-12-03T01:00:00Z',
  received_at: '2026-12-03T01:05:00.123Z',
  source: 'WEBHOOK',
  ...extra,
});
const data = (extra: object = {}) => ({
  shipment_id: SHIPMENT,
  order_id: '00000000-0000-4000-8000-000000000002',
  carrier_code: 'GHN',
  tracking_code: 'GHN123',
  current_status: 'OUT_FOR_DELIVERY',
  current_status_source: 'EVENT',
  current_status_at: '2026-12-03T01:00:00Z',
  recorded_status: 'IN_TRANSIT',
  freshness: { state: 'FRESH', last_received_at: '2026-12-03T01:05:00Z', stale_after_hours: 24 },
  events: [event(1)],
  events_total: 1,
  events_truncated: false,
  ...extra,
});
const body = (d: object = data(), meta: object = {}) => ({
  data: d,
  meta: { correlation_id: 'corr-1', evaluated_at: '2026-12-03T03:00:00Z', ...meta },
});

test('a published answer decodes with its correlation id and server clock', () => {
  const read = decodeResponse(body(), SHIPMENT);
  assert.equal(read?.correlationId, 'corr-1');
  assert.equal(read?.evaluatedAt, '2026-12-03T03:00:00Z');
  assert.equal(read?.tracking.events.length, 1);
  const none = data({
    current_status_source: 'SHIPMENT_RECORD',
    current_status_at: null,
    freshness: { state: 'NO_EVENTS', last_received_at: null, stale_after_hours: 24 },
    events: [],
    events_total: 0,
  });
  assert.ok(decodeResponse(body(none), SHIPMENT));
  const truncated = data({ events_total: 250, events_truncated: true });
  assert.ok(decodeResponse(body(truncated), SHIPMENT));
});

test('the shipment binding compares canonical UUIDs, not the URL spelling', () => {
  // A1 looks the id up case-insensitively and answers with the stored lowercase UUID.
  const lower = '8f3e2a1b-c4d5-4e6f-a7b8-c9d0e1f2a3b4';
  const stored = body(data({ shipment_id: lower }));
  assert.ok(decodeResponse(stored, lower.toUpperCase()));
  assert.ok(decodeResponse(stored, '8F3E2A1B-c4d5-4E6F-a7b8-C9D0E1F2A3B4'));
  assert.equal(decodeResponse(stored, '8f3e2a1b-c4d5-4e6f-a7b8-c9d0e1f2a3b5'), null);
  assert.equal(decodeResponse(body(), `${SHIPMENT} `), null);
  assert.equal(decodeResponse(body(data({ shipment_id: 'not-a-uuid' })), 'not-a-uuid'), null);
});

test('off-contract answers are refused, never shown in part', () => {
  const refused: [string, unknown][] = [
    ['extra data key', body(data({ raw_payload: {} }))],
    ['extra event key', body(data({ events: [{ ...event(1), raw_payload: 'x' }] }))],
    ['another shipment', body(data({ shipment_id: '00000000-0000-4000-8000-000000000009' }))],
    ['unknown status', body(data({ current_status: 'FAILED' }))],
    ['unknown carrier', body(data({ carrier_code: 'VTP' }))],
    ['Feb 30', body(data({ events: [event(1, { occurred_at: '2026-02-30T01:00:00Z' })] }))],
    ['second 60', body(data({ current_status_at: '2026-12-03T01:00:60Z' }))],
    ['event source without time', body(data({ current_status_at: null }))],
    ['record source with time', body(data({ current_status_source: 'SHIPMENT_RECORD' }))],
    [
      'no events but received',
      body(data({ freshness: { ...data().freshness, state: 'NO_EVENTS' } })),
    ],
    ['truncation flag wrong', body(data({ events_total: 3 }))],
    ['total below shown', body(data({ events_total: 0 }))],
    ['duplicate event ids', body(data({ events: [event(1), event(1)], events_total: 2 }))],
    ['fractional total', body(data({ events_total: 1.5 }))],
    ['missing correlation', body(data(), { correlation_id: '' })],
    ['bad clock', body(data(), { evaluated_at: '2026-12-03' })],
    ['no data', { meta: body().meta }],
  ];
  for (const [name, answer] of refused) assert.equal(decodeResponse(answer, SHIPMENT), null, name);
});

test('timestamps need a real calendar day and second below 60', () => {
  assert.ok(isTimestamp('2028-02-29T00:00:00+07:00'));
  assert.ok(!isTimestamp('2026-02-29T00:00:00Z'));
  assert.ok(!isTimestamp('2026-12-03 01:00:00Z'));
  assert.ok(!isTimestamp('2026-12-03T24:00:00Z'));
});

test('age is measured against the server read time, not the browser clock', () => {
  assert.equal(ageText('2026-12-03T02:59:30Z', '2026-12-03T03:00:00Z'), 'vừa xong');
  assert.equal(ageText('2026-12-03T02:15:00Z', '2026-12-03T03:00:00Z'), '45 phút trước');
  assert.equal(ageText('2026-12-02T01:00:00Z', '2026-12-03T07:00:00Z'), '30 giờ trước');
  assert.equal(ageText('2026-11-28T03:00:00Z', '2026-12-03T03:00:00Z'), '5 ngày trước');
  // A receipt after the read time (clock skew) is not an error and never reads as old.
  assert.equal(ageText('2026-12-03T03:05:00Z', '2026-12-03T03:00:00Z'), 'vừa xong');
});

// D8.3 (review round 3): the 401 correlation id outlives AppShell remounting the screen on logout.
const storage = new Map<string, string>();
Object.assign(globalThis, {
  window: globalThis,
  localStorage: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => void storage.set(key, value),
    removeItem: (key: string) => void storage.delete(key),
  },
});
const signIn = (token: string | null) => {
  if (token === null) storage.delete('shipde_token');
  else storage.set('shipde_token', token);
  noteAuthToken(token);
};

test('a 401 for the current sign-in is kept for the remounted screen, then dropped on sign-in', () => {
  resetSessionEnd();
  signIn('token-a');
  const session = beginTrackingSession('token-a');
  let logouts = 0;
  const logout = () => {
    logouts += 1;
    signIn(null);
  };
  assert.equal(reportSessionEnd(session, 'corr-401', logout), true);
  assert.equal(logouts, 1);
  assert.deepEqual(readSessionEnd(), { token: 'token-a', correlationId: 'corr-401' });
  // The next sign-in, even with the same token string, discards it.
  signIn('token-a');
  assert.equal(readSessionEnd(), null);
});

test('a late 401 from an earlier sign-in or a replaced session neither writes nor signs out', () => {
  resetSessionEnd();
  signIn('token-a');
  const earlier = beginTrackingSession('token-a');
  signIn(null);
  signIn('token-a');
  const logout = () => assert.fail('must not sign out');
  assert.equal(reportSessionEnd(earlier, 'corr-old', logout), false);
  signIn('token-b');
  assert.equal(reportSessionEnd(earlier, 'corr-old', logout), false);
  // Another tab stored a newer session after this request started.
  const current = beginTrackingSession('token-b');
  storage.set('shipde_token', 'token-c');
  assert.equal(reportSessionEnd(current, 'corr-stale', logout), false);
  assert.equal(readSessionEnd(), null);
});

test('a remount keeps the record; leaving the page drops it', async () => {
  resetSessionEnd();
  signIn('token-a');
  const release = holdSessionEnd();
  reportSessionEnd(beginTrackingSession('token-a'), 'corr-401', () => signIn(null));
  release();
  const remounted = holdSessionEnd();
  await new Promise((done) => setTimeout(done, 5));
  assert.equal(readSessionEnd()?.correlationId, 'corr-401');
  remounted();
  await new Promise((done) => setTimeout(done, 5));
  assert.equal(readSessionEnd(), null);
});
