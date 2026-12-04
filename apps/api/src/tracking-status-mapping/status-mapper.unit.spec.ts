import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { HttpException } from '@nestjs/common';
import { CanonicalApiException } from '../auth/auth.service';
import { declaresBody } from './resolve-body-guard';
import { parseStatusResolveQuery, type StatusResolveQuery } from './resolve-query';
import { mapTrackingStatus, type StatusMappingVersion } from './status-mapper';
import { TrackingStatusMappingFilter } from './tracking-status-mapping.filter';

const now = new Date('2026-12-02T03:00:00.000Z');
const day = 86_400_000;
const v1From = new Date('2026-10-31T00:00:00.000Z');
const v2From = new Date(v1From.getTime() + 30 * day);
// The FEAT-CAR-01 golden GHN crosswalk (excerpt) as version 1; version 2 drops `storing`.
const ghnV1 = new Map([
  ['ready_to_pick', 'READY_TO_PICK'],
  ['storing', 'IN_TRANSIT'],
  ['delivering', 'OUT_FOR_DELIVERY'],
  ['delivered', 'DELIVERED'],
  ['delivery_fail', 'DELIVERY_FAILED'],
  ['returned', 'RETURNED'],
  ['cancel', 'CANCELLED'],
]);
const ghnV2 = new Map([...ghnV1].filter(([raw]) => raw !== 'storing'));
const ghn: StatusMappingVersion[] = [
  { version: 'GHN-2', effectiveFrom: v2From, entries: ghnV2 },
  { version: 'GHN-1', effectiveFrom: v1From, entries: ghnV1 },
];
// GHTK 13 (compensation) is deliberately absent: it is UNMAPPED, never DAMAGED or LOST.
const ghtk: StatusMappingVersion[] = [
  {
    version: 'GHTK-1',
    effectiveFrom: v1From,
    entries: new Map([
      ['9', 'DELIVERY_FAILED'],
      ['20', 'RETURNING'],
      ['21', 'RETURNED'],
      ['-1', 'CANCELLED'],
    ]),
  },
];
const q = (rawStatus: string, over: Partial<StatusResolveQuery> = {}): StatusResolveQuery => ({
  carrierCode: 'GHN',
  rawStatus,
  at: now,
  ...over,
});
const canonical = (versions: StatusMappingVersion[], query: StatusResolveQuery) =>
  mapTrackingStatus(versions, query).canonical_status;

test('AC-TRK-03-01: a known raw status maps to its canonical status in the version in force', () => {
  assert.deepEqual(mapTrackingStatus(ghn, q('delivery_fail')), {
    carrier_code: 'GHN',
    raw_status: 'delivery_fail',
    disposition: 'MAPPED',
    canonical_status: 'DELIVERY_FAILED',
    reason: null,
    mapping_version: 'GHN-2',
    effective_from: v2From.toISOString(),
    resolved_at: now.toISOString(),
  });
  assert.equal(canonical(ghn, q('delivering')), 'OUT_FOR_DELIVERY');
  assert.equal(canonical(ghtk, q('9', { carrierCode: 'GHTK' })), 'DELIVERY_FAILED');
  assert.equal(canonical(ghtk, q('20', { carrierCode: 'GHTK' })), 'RETURNING');
  assert.equal(canonical(ghtk, q('-1', { carrierCode: 'GHTK' })), 'CANCELLED');
});

test('AC-TRK-03-02: an unknown raw status is UNMAPPED, kept verbatim and never guessed', () => {
  const unknown = mapTrackingStatus(ghn, q('some_weird_unknown_status_xyz'));
  assert.equal(unknown.disposition, 'UNMAPPED');
  assert.equal(unknown.canonical_status, null);
  assert.equal(unknown.reason, 'RAW_STATUS_NOT_MAPPED');
  assert.equal(unknown.raw_status, 'some_weird_unknown_status_xyz');
  assert.equal(unknown.mapping_version, 'GHN-2');
  // Exact keys only: no case folding, trimming or Unicode normalization of the raw value.
  for (const raw of ['Delivered', ' delivered', 'delivered ', 'DELIVERY_FAIL', 'Đang giao']) {
    const r = mapTrackingStatus(ghn, q(raw));
    assert.equal(r.canonical_status, null, raw);
    assert.equal(r.raw_status, raw);
  }
  assert.equal(canonical(ghtk, q('13', { carrierCode: 'GHTK' })), null);
  assert.equal(canonical(ghtk, q('9999', { carrierCode: 'GHTK' })), null);
  // Prototype names are not keys.
  assert.equal(canonical(ghn, q('constructor')), null);
  // A value outside the taxonomy is never passed on.
  const bad: StatusMappingVersion[] = [
    { version: 'X', effectiveFrom: v1From, entries: new Map([['x', 'DRAFT']]) },
  ];
  assert.equal(mapTrackingStatus(bad, q('x')).disposition, 'UNMAPPED');
  // Another carrier's mapping is never used: GHN's key under GHTK's versions is unknown.
  assert.equal(canonical(ghtk, q('delivered', { carrierCode: 'GHTK' })), null);
});

test('AC-TRK-03-03: the version is chosen by instant and never falls back to an older one', () => {
  const before = mapTrackingStatus(ghn, q('storing', { at: new Date(v2From.getTime() - 1) }));
  assert.equal(before.canonical_status, 'IN_TRANSIT');
  assert.equal(before.mapping_version, 'GHN-1');
  // The boundary instant belongs to the later version, which no longer maps `storing`.
  const boundary = mapTrackingStatus(ghn, q('storing', { at: v2From }));
  assert.equal(boundary.mapping_version, 'GHN-2');
  assert.equal(boundary.canonical_status, null);
  assert.equal(boundary.reason, 'RAW_STATUS_NOT_MAPPED');
  const early = mapTrackingStatus(ghn, q('delivered', { at: new Date(v1From.getTime() - 1) }));
  assert.equal(early.reason, 'NO_EFFECTIVE_VERSION');
  assert.equal(early.mapping_version, null);
  assert.equal(early.effective_from, null);
  assert.equal(mapTrackingStatus([], q('delivered')).disposition, 'UNMAPPED');
});

const codes = (query: Record<string, unknown>) =>
  (parseStatusResolveQuery(query, now).fields ?? []).map((f) => `${f.field}:${f.code}`);

test('AC-TRK-03-04: the query is validated without echoing submitted values', () => {
  assert.deepEqual(parseStatusResolveQuery({ carrier_code: 'GHN', raw_status: ' x ' }, now).query, {
    carrierCode: 'GHN',
    rawStatus: ' x ',
    at: now,
  });
  const alias = parseStatusResolveQuery(
    { carrier_code: 'VTP', raw_status: 'Đang giao', at: '2026-01-01T07:00:00+07:00' },
    now
  );
  assert.equal(alias.query?.carrierCode, 'VIETTEL_POST');
  assert.equal(alias.query?.at.toISOString(), '2026-01-01T00:00:00.000Z');
  // Years 0000–0099 are four-digit years too, not 1900–1999 (AC-TRK-03-03 reaches the resolver).
  const early = parseStatusResolveQuery(
    { carrier_code: 'GHN', raw_status: 'x', at: '0099-01-01T00:00:00Z' },
    now
  );
  assert.equal(early.query?.at.toISOString(), '0099-01-01T00:00:00.000Z');
  assert.equal(
    parseStatusResolveQuery({ carrier_code: 'JT', raw_status: '😀'.repeat(100) }, now).query
      ?.rawStatus.length,
    200
  );
  assert.deepEqual(codes({}), ['carrier_code:REQUIRED', 'raw_status:REQUIRED']);
  assert.deepEqual(codes({ carrier_code: 'constructor', raw_status: '😀'.repeat(101) }), [
    'carrier_code:INVALID_FORMAT',
    'raw_status:INVALID_FORMAT',
  ]);
  for (const raw of ['', '   ', 'a\tb', 'a\u0085b', 'a\ud800b']) {
    assert.deepEqual(codes({ carrier_code: 'GHN', raw_status: raw }), [
      'raw_status:INVALID_FORMAT',
    ]);
  }
  for (const at of [
    '2026-12-01',
    '2026-02-30T00:00:00Z',
    '2026-12-01T24:00:00Z',
    '2026-12-01T00:00:00.0001Z',
    '0000-01-01T00:00:00+01:00',
    '9999-12-31T23:00:00-01:00',
  ]) {
    assert.deepEqual(codes({ carrier_code: 'GHN', raw_status: 'x', at }), ['at:INVALID_FORMAT']);
  }
  const mixed = parseStatusResolveQuery(
    { carrier_code: ['GHN', 'GHTK'], raw_status: { a: 'b' }, secret_param: 'leak' },
    now
  ).fields;
  assert.deepEqual(
    mixed?.map((f) => `${f.field}:${f.code}`),
    ['query:UNKNOWN_FIELD', 'carrier_code:INVALID_TYPE', 'raw_status:INVALID_TYPE']
  );
  assert.ok(
    !JSON.stringify(mixed).includes('secret_param') && !JSON.stringify(mixed).includes('leak')
  );
  // A body on the resolve route is refused before parsing; a decimal zero length carries none.
  assert.equal(declaresBody({ 'content-length': '0' }), false);
  assert.equal(declaresBody({ 'content-length': '00' }), false);
  assert.equal(declaresBody({}), false);
  assert.equal(declaresBody({ 'content-length': '2' }), true);
});

function runFilter(exception: unknown) {
  const out: { status?: number; body?: any; headers: Record<string, string> } = { headers: {} };
  const res = {
    setHeader: (k: string, v: string) => ((out.headers[k.toLowerCase()] = v), res),
    status: (s: number) => ((out.status = s), res),
    end: (b: string) => ((out.body = JSON.parse(b)), res),
  };
  const host = {
    switchToHttp: () => ({
      getRequest: () => ({ correlationId: 'cid-1' }),
      getResponse: () => res,
    }),
  };
  const logged: any[] = [];
  const original = console.error;
  console.error = (m: string) => void logged.push(JSON.parse(m));
  try {
    new TrackingStatusMappingFilter().catch(exception, host as any);
  } finally {
    console.error = original;
  }
  return { ...out, logged };
}

test('AC-TRK-03-08: errors keep the canonical envelope and never leak detail', () => {
  // PermissionsGuard's denial carries a sentence, not a token, in next_action.
  const action = 'Vui lòng liên hệ Chủ Shop để được cấp quyền';
  const ok = runFilter(
    new CanonicalApiException(403, 'FORBIDDEN', 'Không có quyền', false, action)
  );
  assert.equal(ok.status, 403);
  assert.equal(ok.body.error.code, 'FORBIDDEN');
  assert.equal(ok.body.error.next_action, action);
  assert.deepEqual(ok.body.meta, { correlation_id: 'cid-1' });
  assert.equal(ok.headers['cache-control'], 'private, no-store');
  const malformed = runFilter(
    new HttpException({ error: { code: 'X', message: 'm', retryable: 'yes' } }, 409)
  );
  assert.equal(malformed.status, 409);
  assert.equal(malformed.body.error.code, 'HTTP_ERROR');
  const badAction = runFilter(
    new HttpException({ error: { code: 'X', message: 'm', retryable: false, next_action: 1 } }, 400)
  );
  assert.equal(badAction.body.error.code, 'HTTP_ERROR');
  const crash = runFilter(new TypeError('db password=hunter2 at 10.0.0.5'));
  assert.equal(crash.status, 503);
  assert.equal(crash.body.error.code, 'SERVICE_UNAVAILABLE');
  assert.equal(crash.body.error.retryable, true);
  assert.ok(!JSON.stringify(crash.body).includes('hunter2'));
  assert.equal(crash.logged.length, 1);
  assert.equal(crash.logged[0].correlationId, 'cid-1');
  assert.deepEqual(crash.logged[0].metadata, { error: 'TypeError' });
  assert.ok(!JSON.stringify(crash.logged).includes('hunter2'));
  const session = runFilter(new CanonicalApiException(401, 'SESSION_INVALID', 'Hết phiên'));
  assert.equal(session.body.error.next_action, 'LOGIN');
  const server = runFilter(new CanonicalApiException(500, 'DB', 'internal detail'));
  assert.equal(server.status, 503);
  assert.equal(server.body.error.code, 'SERVICE_UNAVAILABLE');
});
