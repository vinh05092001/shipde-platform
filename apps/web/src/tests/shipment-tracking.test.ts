import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { decodeResponse, isTimestamp, TrackingError } from '@/features/tracking/tracking-api';
import { ageText, formatTime } from '@/features/tracking/labels';
import { settleAnswer } from '@/features/tracking/useShipmentTracking';
import {
  beginTrackingSession,
  holdSessionEnd,
  noteAuthToken,
  readSessionEnd,
  reportSessionEnd,
  resetSessionEnd,
} from '@/features/tracking/session-end';

// FEAT-TRK-04 Slice B (AC-TRK-04-09/10): the closed getTracking decoder and the server-clock age.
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

// D11.4 (review round 4): the date-time check is pure integers, so years 0000-0099 are real years.
test('every RFC 3339 year 0000-9999 is judged on its own calendar', () => {
  for (const ok of [
    '0099-12-03T03:00:00Z',
    '0000-02-29T00:00:00Z',
    '0004-02-29T23:59:59.5+23:59',
    '9999-12-31T23:59:59-00:00',
    '2026-12-03t01:00:00.123456789z',
  ])
    assert.ok(isTimestamp(ok), ok);
  for (const bad of [
    '0100-02-29T00:00:00Z',
    '0099-02-29T00:00:00Z',
    '0099-13-01T00:00:00Z',
    '0099-12-00T00:00:00Z',
    '2026-12-03T00:60:00Z',
    '2026-12-03T00:00:00+24:00',
    '2026-12-03T00:00:00+07:60',
    '2026-12-03T00:00:00.Z',
    '10000-01-01T00:00:00Z',
  ])
    assert.ok(!isTimestamp(bad), bad);
  const early = data({
    current_status_at: '0099-12-03T03:00:00Z',
    events: [
      event(1, { occurred_at: '0099-12-03T03:00:00Z', received_at: '0000-01-01T00:00:00z' }),
    ],
  });
  assert.ok(decodeResponse(body(early), SHIPMENT));
});

test('times render and age in Vietnam time for every valid year, never via Date or Intl', () => {
  assert.equal(formatTime('0099-12-03T03:00:00Z'), '10:00 03/12/0099');
  assert.equal(formatTime('0000-01-01T00:00:00Z'), '07:00 01/01/0000');
  assert.equal(formatTime('2026-12-03t20:30:00.999999999+02:00'), '01:30 04/12/2026');
  assert.equal(ageText('0099-12-03T02:15:00Z', '0099-12-03T03:00:00Z'), '45 phút trước');
  assert.equal(ageText('0099-12-31T23:00:00z', '0100-01-01t07:00:00+07:00'), '1 giờ trước');
  assert.equal(ageText('2026-12-03T02:14:00.000000001Z', '2026-12-03T03:00:00Z'), '45 phút trước');
});

test('age is measured against the server read time, not the browser clock', () => {
  assert.equal(ageText('2026-12-03T02:59:30Z', '2026-12-03T03:00:00Z'), 'vừa xong');
  assert.equal(ageText('2026-12-03T02:15:00Z', '2026-12-03T03:00:00Z'), '45 phút trước');
  assert.equal(ageText('2026-12-02T01:00:00Z', '2026-12-03T07:00:00Z'), '30 giờ trước');
  assert.equal(ageText('2026-11-28T03:00:00Z', '2026-12-03T03:00:00Z'), '5 ngày trước');
  // A receipt after the read time (clock skew) is not an error and never reads as old.
  assert.equal(ageText('2026-12-03T03:05:00Z', '2026-12-03T03:00:00Z'), 'vừa xong');
});

// D11.3 (review round 3): the 401 correlation id outlives AppShell remounting the screen on logout.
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
  if (token === null) storage.delete('shipde_session_ref');
  else storage.set('shipde_session_ref', token);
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
  storage.set('shipde_session_ref', 'token-c');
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

// D11.3 (review round 4): a stale answer is dropped whole; nothing from its response is shown.
test('a stale answer of any kind shows session changed with no lookup code', () => {
  storage.set('shipde_session_ref', 'token-b');
  const session = { token: 'token-a', generation: 1 };
  const read = decodeResponse(body(), SHIPMENT);
  assert.ok(read);
  const never = () => assert.fail('a stale 401 must not reach the session handler');
  const answers: [string, { read: NonNullable<typeof read> } | { caught: unknown }][] = [
    ['success', { read }],
    ['401', { caught: new TrackingError('session', 'corr-old') }],
    ['403', { caught: new TrackingError('forbidden', 'corr-403') }],
    ['404', { caught: new TrackingError('not_found', 'corr-404') }],
    ['503', { caught: new TrackingError('unavailable', 'corr-503') }],
    ['off-contract body', { caught: new TrackingError('unavailable', 'corr-late') }],
    ['network', { caught: new TypeError('fetch failed') }],
  ];
  for (const [name, answer] of answers) {
    const settled = settleAnswer(answer, session, never);
    assert.equal(settled.read, null, name);
    assert.equal(settled.error?.kind, 'session_changed', name);
    assert.equal(settled.error?.correlationId, null, name);
  }
  // A 401 for an earlier sign-in of the stored token: refused by the handler, then dropped too.
  storage.set('shipde_session_ref', 'token-a');
  const refused = settleAnswer(
    { caught: new TrackingError('session', 'corr-old') },
    session,
    () => false
  );
  assert.equal(refused.error?.kind, 'session_changed');
  assert.equal(refused.error?.correlationId, null);
  // The current session's own answers keep their codes.
  let handed: string | null = null;
  const current = settleAnswer(
    { caught: new TrackingError('session', 'corr-401') },
    session,
    (id) => ((handed = id), true)
  );
  assert.equal(current.error?.kind, 'session');
  assert.equal(handed, 'corr-401');
  const forbidden = settleAnswer(
    { caught: new TrackingError('forbidden', 'corr-403') },
    session,
    never
  );
  assert.equal(forbidden.error?.correlationId, 'corr-403');
  assert.equal(settleAnswer({ read }, session, never).read, read);
});
