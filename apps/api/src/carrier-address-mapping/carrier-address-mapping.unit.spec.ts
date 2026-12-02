import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import { CarrierAddressMappingFilter } from './carrier-address-mapping.filter';
import { buildResolution, type MappingEntryRow, type MappingVersionRow } from './resolution';
import { parseResolveQuery, type ResolveQuery } from './resolve-query';

const now = new Date('2026-12-02T03:00:00.000Z');
const version: MappingVersionRow = {
  version: 'GHN-TEST-1',
  effectiveFrom: new Date('2026-12-01T00:00:00.000Z'),
  effectiveTo: null,
  source: 'synthetic unit fixture',
};
const entries: MappingEntryRow[] = [
  { level: 'PROVINCE', canonicalCode: '79', carrierIdentifier: 'P-79' },
  { level: 'DISTRICT', canonicalCode: '760', carrierIdentifier: 'D-760' },
  { level: 'WARD', canonicalCode: '26740', carrierIdentifier: 'W-26740' },
];
const query = (over: Partial<ResolveQuery> = {}): ResolveQuery => ({
  carrierCode: 'GHN',
  province: '79',
  district: '760',
  ward: '26740',
  at: now,
  ...over,
});
const codes = (q: Record<string, unknown>) =>
  (parseResolveQuery(q, now).fields ?? []).map((f) => `${f.field}:${f.code}`);

test('AC-ADR-02-01: the resolve query is validated without echoing values', () => {
  const ok = parseResolveQuery({ carrier_code: 'GHN', province_code: '01' }, now);
  assert.deepEqual(ok.query, {
    carrierCode: 'GHN',
    province: '01',
    district: null,
    ward: null,
    at: now,
  });
  const at = parseResolveQuery(
    {
      carrier_code: 'JT',
      province_code: '79',
      ward_code: '26740',
      at: '2026-01-01T07:00:00+07:00',
    },
    now
  );
  assert.equal(at.query?.at.toISOString(), '2026-01-01T00:00:00.000Z');
  assert.equal(at.query?.district, null);
  assert.deepEqual(codes({}), ['carrier_code:REQUIRED', 'province_code:REQUIRED']);
  assert.deepEqual(
    codes({ carrier_code: 'ghn', province_code: '7 9', district_code: 'Q1', at: '2026-12-01' }),
    [
      'carrier_code:INVALID_FORMAT',
      'province_code:INVALID_FORMAT',
      'district_code:INVALID_FORMAT',
      'at:INVALID_FORMAT',
    ]
  );
  assert.deepEqual(codes({ carrier_code: 'VTP', province_code: '79' }), [
    'carrier_code:INVALID_FORMAT',
  ]);
  const secret = 'street_secret';
  const unknown = parseResolveQuery(
    { carrier_code: 'GHN', province_code: ['79', '01'], [secret]: secret },
    now
  );
  assert.deepEqual(
    unknown.fields?.map((f) => `${f.field}:${f.code}`),
    ['query:UNKNOWN_FIELD', 'province_code:INVALID_TYPE']
  );
  assert.ok(!JSON.stringify(unknown).includes(secret));
});

test('AC-ADR-02-02: every supplied level mapped in the effective version is MAPPED', () => {
  const result = buildResolution(query(), version, entries);
  assert.deepEqual(result, {
    status: 'MAPPED',
    reason: null,
    unmapped_level: null,
    carrier_code: 'GHN',
    mapping_version: 'GHN-TEST-1',
    effective_from: '2026-12-01T00:00:00.000Z',
    effective_to: null,
    source: 'synthetic unit fixture',
    resolved_at: '2026-12-02T03:00:00.000Z',
    province: { canonical_code: '79', carrier_identifier: 'P-79' },
    district: { canonical_code: '760', carrier_identifier: 'D-760' },
    ward: { canonical_code: '26740', carrier_identifier: 'W-26740' },
  });
  assert.deepEqual(buildResolution(query(), version, entries), result);
  const twoTier = buildResolution(query({ district: null }), version, entries);
  assert.equal(twoTier.status, 'MAPPED');
  assert.equal(twoTier.district, null);
});

test('AC-ADR-02-03: a missing code is NOT_MAPPED at the first unmapped level, never guessed', () => {
  const ward = buildResolution(query({ ward: '26743' }), version, entries);
  assert.equal(ward.status, 'NOT_MAPPED');
  assert.equal(ward.reason, 'CODE_NOT_MAPPED');
  assert.equal(ward.unmapped_level, 'WARD');
  assert.deepEqual(ward.ward, { canonical_code: '26743', carrier_identifier: null });
  // A code mapped only at another level does not count for this one.
  const crossLevel = buildResolution(query({ district: '79' }), version, entries);
  assert.equal(crossLevel.unmapped_level, 'DISTRICT');
  assert.equal(crossLevel.district?.carrier_identifier, null);
  const first = buildResolution(query({ province: '01', ward: '1' }), version, entries);
  assert.equal(first.unmapped_level, 'PROVINCE');
});

test('AC-ADR-02-04: no effective version is NOT_MAPPED with no version metadata', () => {
  const result = buildResolution(query(), null, []);
  assert.equal(result.status, 'NOT_MAPPED');
  assert.equal(result.reason, 'NO_EFFECTIVE_VERSION');
  assert.equal(result.mapping_version, null);
  assert.equal(result.effective_from, null);
  assert.equal(result.source, null);
  assert.equal(result.province.carrier_identifier, null);
});

test('AC-ADR-02-07: the filter keeps the envelope and hides unexpected failures', () => {
  const sent: { status?: number; body?: unknown; headers: Record<string, string> } = {
    headers: {},
  };
  const res = {
    setHeader: (k: string, v: string) => (sent.headers[k.toLowerCase()] = v),
    status: (s: number) => ((sent.status = s), res),
    json: (b: unknown) => ((sent.body = b), res),
  };
  const host = (correlationId?: string) =>
    ({
      switchToHttp: () => ({ getRequest: () => ({ correlationId }), getResponse: () => res }),
    }) as never;
  const filter = new CarrierAddressMappingFilter();
  filter.catch(new Error('db password=hunter2 at 10.0.0.5'), host('corr-1'));
  assert.equal(sent.status, 500);
  assert.deepEqual(sent.body, {
    error: {
      code: 'INTERNAL_ERROR',
      message: 'Không thể tra cứu mã địa chỉ của hãng lúc này',
      retryable: true,
    },
    meta: { correlation_id: 'corr-1' },
  });
  assert.equal(sent.headers['cache-control'], 'private, no-store');
  filter.catch(new CanonicalApiException(403, 'FORBIDDEN', 'x'), host());
  assert.equal(sent.status, 403);
  const body = sent.body as { error: { code: string }; meta: { correlation_id: string } };
  assert.equal(body.error.code, 'FORBIDDEN');
  assert.ok(body.meta.correlation_id);
  assert.equal(sent.headers['x-correlation-id'], body.meta.correlation_id);
});
