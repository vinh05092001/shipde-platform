import * as assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { decodeLateCheck, parseReferenceHours, runLateCheck } from '@/features/late-delivery/api';
import { MatchError } from '@/features/waybill-matching/api';

// FEAT-AUD-06 Slice B: the typed reference (D12), strict decoding of
// checkCarrierStatementLateDelivery (D13) and the failure kind of every answer (D15).
const IMPORT = 'aaaaaaaa-0000-4000-8000-000000000001';
const REF = 24;
const finding = (row: number, over: Record<string, unknown> = {}) => ({
  row_number: row,
  waybill: `GHN${row}`,
  shipment_id: 'dddddddd-0000-4000-8000-000000000004',
  outcome: 'LATE_SUSPECTED',
  evidence_level: 'SUSPECTED',
  picked_up_at: '2026-12-01T00:00:00.000Z',
  delivered_at: '2026-12-02T01:30:59.000Z',
  transit_minutes: 1530,
  over_minutes: 90,
  delivery_attempts: 2,
  ...over,
});
const data = (over: Record<string, unknown> = {}) => ({
  import_id: IMPORT,
  carrier_account_id: 'bbbbbbbb-0000-4000-8000-000000000002',
  reference_hours: REF,
  evidence_level: 'SUSPECTED',
  unverified_evidence: ['DELIVERY_POLICY', 'DELAY_CAUSE'],
  line_count: 6,
  counts: { ON_TIME: 1, LATE_SUSPECTED: 2, NOT_DELIVERED: 1, NO_SHIPMENT: 1, UNVERIFIABLE: 1 },
  findings: [finding(2), finding(5)],
  findings_truncated: false,
  checked_by: 'cccccccc-0000-4000-8000-000000000003',
  checked_at: '2026-12-04T03:00:00.000Z',
  ...over,
});
const body = (over: Record<string, unknown> = {}) => ({
  data: data(over),
  meta: { correlation_id: 'corr-1' },
});

test('AC-AUD-06-06: only 1-720 whole hours without a leading zero is a reference', () => {
  for (const ok of ['1', '24', '99', '720']) assert.equal(parseReferenceHours(ok), Number(ok));
  for (const bad of ['', '0', '024', '721', '1000', '2.5', ' 24', '24 ', '+24', '-1', '1e2', '٢٤'])
    assert.equal(parseReferenceHours(bad), null, bad);
});

test('AC-AUD-06-06: a closed answer for the sent import and reference decodes', () => {
  assert.deepEqual(decodeLateCheck(body(), IMPORT, REF), data());
  assert.deepEqual(decodeLateCheck(body(), IMPORT.toUpperCase(), REF), data());
  const many = Array.from({ length: 100 }, (_, i) => finding(i + 1));
  const truncated = {
    counts: { ON_TIME: 0, LATE_SUSPECTED: 130, NOT_DELIVERED: 0, NO_SHIPMENT: 0, UNVERIFIABLE: 0 },
    line_count: 130,
    findings: many,
    findings_truncated: true,
  };
  assert.notEqual(decodeLateCheck(body(truncated), IMPORT, REF), null);
  const none = {
    counts: { ON_TIME: 3, LATE_SUSPECTED: 0, NOT_DELIVERED: 0, NO_SHIPMENT: 0, UNVERIFIABLE: 0 },
    line_count: 3,
    findings: [],
  };
  assert.notEqual(decodeLateCheck(body(none), IMPORT, REF), null);
});

test('AC-AUD-06-07: an off-contract answer never decodes', () => {
  const broken: unknown[] = [
    null,
    { data: data() },
    { ...body(), extra: 1 },
    { data: data(), meta: { correlation_id: 'c', page: 1 } },
    body({ import_id: 'aaaaaaaa-0000-4000-8000-000000000009' }),
    body({ reference_hours: 48 }),
    body({ evidence_level: 'VERIFIED' }),
    body({ unverified_evidence: ['DELIVERY_POLICY'] }),
    body({ unverified_evidence: ['DELIVERY_POLICY', 'DELIVERY_POLICY'] }),
    body({ line_count: 7 }),
    body({ counts: { ON_TIME: 2, LATE_SUSPECTED: 2, NOT_DELIVERED: 1, NO_SHIPMENT: 1 } }),
    body({ findings: [finding(2)] }),
    body({ findings: [finding(5), finding(2)] }),
    body({ findings: [finding(2), finding(2)] }),
    body({ findings_truncated: true }),
    body({ findings: [finding(2), finding(5, { over_minutes: 91 })] }),
    body({ findings: [finding(2), finding(5, { transit_minutes: 1531, over_minutes: 91 })] }),
    body({ findings: [finding(2), finding(5, { delivered_at: '2026-11-30T00:00:00.000Z' })] }),
    body({ findings: [finding(2), finding(5, { evidence_level: 'VERIFIED' })] }),
    body({ findings: [finding(2), finding(5, { waiver_vnd: 10000 })] }),
    body({ findings: [finding(2), finding(5, { waybill: '' })] }),
    body({ checked_at: '2026-02-30T00:00:00Z' }),
    body({ amount_vnd: 0 }),
  ];
  for (const b of broken) assert.equal(decodeLateCheck(b, IMPORT, REF), null, JSON.stringify(b));
});

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});
const reply = (status: number, json: unknown, headers: Record<string, string> = {}) => {
  const sent: { url: string; init: RequestInit }[] = [];
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    sent.push({ url, init });
    return new Response(JSON.stringify(json), { status, headers });
  }) as typeof fetch;
  return sent;
};
const run = (onStatus: (s: number) => void = () => {}) =>
  runLateCheck('tok', IMPORT, REF, onStatus, new AbortController().signal);

test('AC-AUD-06-06: 201 is a fresh run, 200 the stored result; only the reference is sent', async () => {
  const sent = reply(201, body());
  const fresh = await run();
  assert.equal(fresh.created, true);
  assert.equal(fresh.correlationId, 'corr-1');
  assert.equal(sent[0].init.method, 'POST');
  assert.equal(sent[0].init.body, undefined);
  assert.ok(sent[0].url.endsWith(`/imports/${IMPORT}/late-delivery-findings?reference_hours=24`));
  reply(200, body());
  assert.equal((await run()).created, false);
});

test('AC-AUD-06-07: a 2xx answer for another reference is outcome unknown', async () => {
  reply(201, body({ reference_hours: 48 }), { 'x-correlation-id': 'corr-h' });
  await assert.rejects(
    run(),
    (e) => e instanceof MatchError && e.kind === 'unknown' && e.correlationId === 'corr-1'
  );
});

test('AC-AUD-06-08: each failure maps to its own kind, status seen before the body', async () => {
  const err = (code: string) => ({
    error: { code, message: 'SERVER-ONLY-TEXT' },
    meta: { correlation_id: 'corr-e' },
  });
  const cases: [number, unknown, string][] = [
    [401, err('SESSION_INVALID'), 'expired'],
    [403, err('FORBIDDEN'), 'forbidden'],
    [404, err('NOT_FOUND'), 'not_found'],
    [409, err('IMPORT_NOT_STAGED'), 'not_staged'],
    [409, err('CONFLICT'), 'busy'],
    [400, err('VALIDATION_ERROR'), 'unknown'],
    [500, err('INTERNAL'), 'unknown'],
  ];
  for (const [status, json, kind] of cases) {
    reply(status, json);
    const seen: number[] = [];
    await assert.rejects(
      run((s) => seen.push(s)),
      (e) => e instanceof MatchError && e.kind === kind && e.correlationId === 'corr-e',
      `${status}`
    );
    assert.deepEqual(seen, [status]);
  }
  globalThis.fetch = (async () => {
    throw new TypeError('network');
  }) as unknown as typeof fetch;
  await assert.rejects(run(), (e) => e instanceof MatchError && e.kind === 'unknown');
});
