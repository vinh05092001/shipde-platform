import 'reflect-metadata';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import { registerLateDeliveryGuard, rewriteLateDeliveryPath } from './late-delivery-guard';
import {
  LATE_OUTCOMES,
  lateCheckView,
  lateResult,
  referenceHours,
  type StoredLateFinding,
} from './late-delivery-rules';

const IMPORT = '33333333-3333-4333-8333-333333333333';
const ACCOUNT = '44444444-4444-4444-8444-444444444444';
const SHIP = (n: number) => `55555555-5555-4555-8555-${String(n).padStart(12, '0')}`;
const MIGRATION = join(
  __dirname,
  '../../../../prisma/migrations/20261205030000_feat_aud_06_late_delivery_findings/migration.sql'
);
const T0 = new Date('2026-11-20T08:00:00.000Z');
const after = (minutes: number) => new Date(T0.getTime() + minutes * 60_000);
const timeline = (minutes: number | null, attempts = 1) => ({
  picked_up_at: T0,
  delivered_at: minutes === null ? null : after(minutes),
  out_for_delivery_events: attempts,
});
const stored = (n: number, outcome: string, x: Partial<StoredLateFinding> = {}) => ({
  row_number: n,
  waybill: `GH${n}`,
  reference_hours: 48,
  shipment_id: SHIP(n),
  outcome,
  picked_up_at: T0,
  delivered_at: after(3000),
  transit_minutes: 3000,
  over_minutes: 120,
  delivery_attempts: 2,
  created_by: '22222222-2222-4222-8222-222222222222',
  created_at: new Date('2026-12-05T09:00:00.000Z'),
  ...x,
});
const corrupt = (e: CanonicalApiException) => e.getStatus() === 500 && !e.retryable;
const statement = { id: IMPORT, carrier_account_id: ACCOUNT };

test('AC-AUD-06-01 transit beyond the reference is a late candidate, with no money', () => {
  const s = { id: SHIP(1), current_status: 'DELIVERED' };
  assert.deepEqual(lateResult(48, s, timeline(48 * 60 + 1, 2)), {
    shipment_id: SHIP(1),
    outcome: 'LATE_SUSPECTED',
    picked_up_at: T0,
    delivered_at: after(48 * 60 + 1),
    transit_minutes: 2881,
    over_minutes: 1,
    delivery_attempts: 2,
  });
  assert.equal(lateResult(48, s, timeline(48 * 60)).outcome, 'ON_TIME', 'the reference is on time');
  assert.equal(lateResult(48, s, timeline(10)).over_minutes, 10 - 2880);
  const keys = Object.keys(lateResult(48, s, timeline(5000))).join();
  assert.equal(/vnd|amount|fee|verified/.test(keys), false, 'a candidate never carries money');
});

test('AC-AUD-06-02 no shipment, not delivered and missing tracking are never compared', () => {
  const none = {
    picked_up_at: null,
    delivered_at: null,
    transit_minutes: null,
    over_minutes: null,
  };
  assert.deepEqual(lateResult(48, undefined, undefined), {
    shipment_id: null,
    outcome: 'NO_SHIPMENT',
    ...none,
    delivery_attempts: null,
  });
  const returned = lateResult(48, { id: SHIP(2), current_status: 'RETURNED' }, timeline(9000));
  assert.deepEqual(returned, {
    shipment_id: SHIP(2),
    outcome: 'NOT_DELIVERED',
    ...none,
    delivery_attempts: null,
  });
  const s = { id: SHIP(3), current_status: 'DELIVERED' };
  for (const t of [undefined, timeline(null), { ...timeline(10), picked_up_at: null }]) {
    const r = lateResult(48, s, t);
    assert.equal(r.outcome, 'UNVERIFIABLE');
    assert.equal(r.transit_minutes, null);
  }
  const reversed = lateResult(48, s, timeline(-5));
  assert.equal(reversed.outcome, 'UNVERIFIABLE', 'delivered before pickup is contradictory');
  assert.equal(reversed.over_minutes, null);
});

test('AC-AUD-06-01 view is always SUSPECTED, counts every outcome and fails closed', () => {
  const rows = [
    stored(1, 'ON_TIME', { transit_minutes: 60, over_minutes: -2820 }),
    ...Array.from({ length: 101 }, (_, i) => stored(i + 2, 'LATE_SUSPECTED')),
    stored(200, 'NO_SHIPMENT', { shipment_id: null }),
  ];
  const view = lateCheckView(statement, 48, rows);
  assert.deepEqual(view.counts, {
    ON_TIME: 1,
    LATE_SUSPECTED: 101,
    NOT_DELIVERED: 0,
    NO_SHIPMENT: 1,
    UNVERIFIABLE: 0,
  });
  assert.equal(view.evidence_level, 'SUSPECTED');
  assert.deepEqual(view.unverified_evidence, ['DELIVERY_POLICY', 'DELAY_CAUSE']);
  assert.equal(view.findings.length, 100);
  assert.equal(view.findings_truncated, true);
  assert.equal(view.findings[0].evidence_level, 'SUSPECTED');
  assert.equal(view.findings[0].delivered_at, after(3000).toISOString());
  assert.throws(() => lateCheckView(statement, 48, []), corrupt);
  const bad = [stored(1, 'LATE_SUSPECTED', { over_minutes: null })];
  assert.throws(() => lateCheckView(statement, 48, bad), corrupt);
  assert.throws(() => lateCheckView(statement, 48, [stored(1, 'LATE_VERIFIED')]), corrupt);
  assert.throws(() => lateCheckView(statement, 72, [stored(1, 'ON_TIME')]), corrupt);
});

test('AC-AUD-06-02 the stored outcome CHECK lists exactly the outcomes the code writes', () => {
  const sql = readFileSync(MIGRATION, 'utf8');
  const m = /"outcome" IN \(([^)]*)\)/.exec(sql);
  assert.ok(m);
  const listed = [...m[1].matchAll(/'([A-Z_]+)'/g)].map((v) => v[1]).sort();
  assert.deepEqual(listed, [...LATE_OUTCOMES].sort());
});

test('AC-AUD-06-05 reference_hours is required once, 1..720, and nothing else is accepted', () => {
  const url = (q: string) =>
    `/api/v1/carrier-statements/imports/${IMPORT}/late-delivery-findings${q}`;
  assert.equal(referenceHours(url('?reference_hours=48')), 48);
  assert.equal(referenceHours(url('?reference_hours=720#x')), 720);
  const code = (q: string) => {
    try {
      referenceHours(url(q));
      return 'accepted';
    } catch (e) {
      const err = e as CanonicalApiException;
      assert.equal(err.getStatus(), 400);
      assert.equal(JSON.stringify(err.getResponse()).includes('999'), false, 'never echoed');
      return (err.getResponse() as any).error.fields[0].code;
    }
  };
  assert.equal(code(''), 'REQUIRED');
  assert.equal(code('?reference_hours=1&reference_hours=2'), 'REQUIRED');
  for (const v of ['0', '048', '721', '999', '1.5', '-1', '+48', '1e2', ' 48', ''])
    assert.equal(code(`?reference_hours=${encodeURIComponent(v)}`), 'OUT_OF_RANGE', v);
  assert.equal(code('?reference_hours=48&page=1'), 'UNKNOWN_PARAMETER');
});

test('AC-AUD-06-05 the raw query is split by hand: no second `?`, `+`, bad escapes or empty pairs', () => {
  const url = (q: string) =>
    `/api/v1/carrier-statements/imports/${IMPORT}/late-delivery-findings${q}`;
  const code = (q: string) => {
    try {
      return referenceHours(url(q));
    } catch (e) {
      const err = e as CanonicalApiException;
      assert.equal(err.getStatus(), 400, q);
      assert.equal((err.getResponse() as any).error.code, 'VALIDATION_ERROR', q);
      return (err.getResponse() as any).error.fields[0].code;
    }
  };
  // The key is `?reference_hours`: URLSearchParams would strip the second `?` and accept it.
  assert.equal(code('??reference_hours=24'), 'UNKNOWN_PARAMETER');
  assert.equal(code('?reference_hours=24&?reference_hours=24'), 'UNKNOWN_PARAMETER');
  assert.equal(code('?reference_hours=24?x=1'), 'OUT_OF_RANGE');
  for (const q of ['?reference_hours=24&', '?&reference_hours=24', '?reference_hours=24&&'])
    assert.equal(code(q), 'UNKNOWN_PARAMETER', q);
  assert.equal(code('?reference%5Fhours=24'), 24, 'a percent-encoded key decodes strictly');
  assert.equal(code('?reference_hours=%32%34'), 24, 'percent-encoded ASCII digits');
  assert.equal(code('?reference+hours=24'), 'UNKNOWN_PARAMETER', '`+` is not a space');
  assert.equal(code('?reference_hours%FF=24'), 'UNKNOWN_PARAMETER');
  assert.equal(code('?reference_hours=%FF'), 'OUT_OF_RANGE');
  assert.equal(code('?reference_hours=24%'), 'OUT_OF_RANGE');
  assert.equal(code('?reference_hours=+48'), 'OUT_OF_RANGE');
  assert.equal(code('?reference_hours=%EF%BC%94%EF%BC%98'), 'OUT_OF_RANGE', 'fullwidth digits');
  assert.equal(code('?reference_hours=%D9%A4%D9%A8'), 'OUT_OF_RANGE', 'Arabic-Indic digits');
  assert.equal(code('?reference_hours=24&reference%5Fhours=24'), 'REQUIRED', 'repeated');
  assert.equal(code('?reference_hours'), 'OUT_OF_RANGE');
  assert.equal(code('?'), 'REQUIRED');
});

test('AC-AUD-06-05 the path guard rewrites an undecodable id and refuses any body', () => {
  const path = (id: string) => `/api/v1/carrier-statements/imports/${id}/late-delivery-findings`;
  assert.equal(
    rewriteLateDeliveryPath(`${path('%FF')}?reference_hours=4`),
    `${path('invalid')}?reference_hours=4`
  );
  assert.equal(rewriteLateDeliveryPath(path('%41')), path('%41'));
  let mw: (req: any, res: any, next: () => void) => void = () => {};
  registerLateDeliveryGuard({ use: (fn: typeof mw) => (mw = fn) });
  const call = (headers: Record<string, string>, method = 'POST') => {
    const out = { status: 0, body: '', next: false };
    const req = { method, url: `${path(IMPORT)}?reference_hours=4`, headers, resume() {} };
    const res = { writeHead: (s: number) => (out.status = s), end: (b: string) => (out.body = b) };
    mw(req, res, () => (out.next = true));
    return out;
  };
  assert.equal(call({ 'content-length': '00' }).next, true, '00 is an empty body');
  assert.equal(call({}).next, true);
  const refused = call({ 'content-length': '2' });
  assert.equal(refused.status, 400);
  assert.equal(JSON.parse(refused.body).error.fields[0].code, 'NOT_ALLOWED');
  assert.equal(call({ 'transfer-encoding': 'chunked' }).status, 400);
  assert.equal(call({ 'content-length': '2' }, 'GET').next, true, 'other methods are untouched');
});
