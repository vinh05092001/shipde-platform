import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { SEED_ELIGIBILITY_RULES, type EligibilityRules } from './eligibility-rules';
import { fromProbe, inputHash, precheck, type Candidate } from './evaluate';
import { parseServiceabilityInput, type ServiceabilityInput } from './serviceability-input';
import { probeRequest, probeWithDeadline, type ProbeOutcome } from './serviceability-probe';

const now = new Date('2026-12-02T00:00:00Z');
const body = {
  origin: { province_code: '79', district_code: '760', ward_code: '26740' },
  destination: { province_code: '01', district_code: '001', ward_code: '00004' },
  parcel: { weight_g: 1200, length_cm: 30, width_cm: 20, height_cm: 10 },
  cod_amount_vnd: 500_000,
  goods_categories: ['GENERAL'],
};

function input(overrides: Record<string, unknown> = {}): ServiceabilityInput {
  const parsed = parseServiceabilityInput({ ...body, ...overrides });
  assert.ok(parsed.input, JSON.stringify(parsed.fields));
  return parsed.input;
}

function candidate(
  account: Partial<Candidate['account']> = {},
  service: Partial<Candidate['service']> = {}
): Candidate {
  return {
    account: {
      id: '7f9c1f43-6f3c-4a55-9b7a-0a4a3c1d2e01',
      carrier_code: 'GHN',
      environment: 'sandbox',
      status: 'ACTIVE',
      expires_at: null,
      ...account,
    },
    service: {
      code: 'GHN_STANDARD',
      service_type: 'STANDARD',
      evidence_level: 'VERIFIED_OFFICIAL',
      ...service,
    },
  };
}

const decide = (c: Candidate, i: ServiceabilityInput, rules = SEED_ELIGIBILITY_RULES) =>
  precheck(c, i, rules, now);
const codes = (v: ReturnType<typeof precheck>) =>
  v && [v.availability, ...v.reasons.map((r) => r.field ?? r.code)];

test('AC-AVL-01-01: the body is validated without echoing values', () => {
  const ok = input({ goods_categories: ['LIQUID', 'GENERAL', 'LIQUID'] });
  assert.deepEqual(ok.goods_categories, ['GENERAL', 'LIQUID']);
  assert.deepEqual(ok.parcel.dimensions_cm, [30, 20, 10]);
  const noDims = input({ parcel: { weight_g: 1 }, cod_amount_vnd: 0 });
  assert.equal(noDims.parcel.dimensions_cm, null);
  const fields = (raw: unknown) =>
    parseServiceabilityInput(raw).fields?.map((f) => `${f.field}:${f.code}`);
  assert.deepEqual(fields(null), ['body:INVALID_TYPE']);
  assert.deepEqual(fields([]), ['body:INVALID_TYPE']);
  assert.deepEqual(
    fields({
      origin: { province_code: 79, district_code: null, street: 'Lê Lợi' },
      destination: { province_code: '1' },
      parcel: { weight_g: 1.5, length_cm: 10 },
      cod_amount_vnd: -1,
      goods_categories: ['GENERAL', 'GUNPOWDER'],
      note: 'x',
    }),
    [
      'body:UNKNOWN_FIELD',
      'origin:UNKNOWN_FIELD',
      'origin.province_code:INVALID_TYPE',
      'origin.district_code:INVALID_TYPE',
      'destination.province_code:INVALID_FORMAT',
      'parcel.weight_g:INVALID_TYPE',
      'parcel.width_cm:REQUIRED',
      'parcel.height_cm:REQUIRED',
      'cod_amount_vnd:OUT_OF_RANGE',
      'goods_categories:INVALID_FORMAT',
    ]
  );
  const missing = parseServiceabilityInput(JSON.parse('{"__proto__":{"origin":{}}}'));
  assert.ok(missing.fields?.some((f) => f.field === 'origin' && f.code === 'REQUIRED'));
  const text = JSON.stringify(parseServiceabilityInput({ ...body, note: 'Lê Lợi' }));
  assert.ok(!text.includes('Lê Lợi') && !text.includes('note'));
});

test('AC-AVL-01-02: account state decides before any rule or carrier', () => {
  const ok = input();
  for (const status of ['TESTING', 'DRAFT', 'INVALID', 'EXPIRED', 'REVOKED', 'active'])
    assert.deepEqual(codes(decide(candidate({ status }), ok)), [
      'ACCOUNT_ACTION_REQUIRED',
      'ACCOUNT_NOT_ACTIVE',
    ]);
  const expired = candidate({ expires_at: now });
  assert.deepEqual(codes(decide(expired, ok)), ['ACCOUNT_ACTION_REQUIRED', 'ACCOUNT_EXPIRED']);
  const degraded = candidate({ status: 'DEGRADED' });
  assert.deepEqual(codes(decide(degraded, ok)), ['UNKNOWN_ERROR', 'CARRIER_DEGRADED']);
  assert.deepEqual(codes(decide(degraded, input({ cod_amount_vnd: 60_000_000 }))), [
    'UNSUPPORTED',
    'COD_LIMIT_EXCEEDED',
  ]);
  assert.equal(decide(candidate(), ok), null);
});

test('AC-AVL-01-03: route needs the carrier address level and a served province', () => {
  const noWard = input({ destination: { province_code: '01', district_code: '001' } });
  assert.deepEqual(codes(decide(candidate(), noWard)), ['INPUT_REQUIRED', 'destination.ward_code']);
  const provinceOnly = input({ origin: { province_code: '79' } });
  assert.deepEqual(codes(decide(candidate({ carrier_code: 'GHTK' }), provinceOnly)), [
    'INPUT_REQUIRED',
    'origin.district_code',
  ]);
  assert.equal(decide(candidate({ carrier_code: 'GHTK' }), noWard), null);
  const rules: EligibilityRules = {
    ...SEED_ELIGIBILITY_RULES,
    GHN: { ...SEED_ELIGIBILITY_RULES.GHN, unserved_provinces: ['01'] },
  };
  assert.deepEqual(codes(decide(candidate(), input(), rules)), ['UNSUPPORTED', 'ROUTE_NOT_SERVED']);
});

test('AC-AVL-01-04: parcel, COD and goods rules list every violation in a fixed order', () => {
  const atLimits = input({
    parcel: { weight_g: 50_000, length_cm: 200, width_cm: 1, height_cm: 1 },
    cod_amount_vnd: 50_000_000,
  });
  assert.equal(decide(candidate(), atLimits), null);
  const over = input({
    parcel: { weight_g: 50_001, length_cm: 201, width_cm: 1, height_cm: 1 },
    cod_amount_vnd: 50_000_001,
    goods_categories: ['FLAMMABLE', 'BATTERY'],
  });
  const fast = candidate({}, { code: 'GHN_FAST', service_type: 'FAST' });
  assert.deepEqual(codes(decide(fast, over)), [
    'UNSUPPORTED',
    'WEIGHT_LIMIT_EXCEEDED',
    'SIZE_LIMIT_EXCEEDED',
    'COD_LIMIT_EXCEEDED',
    'GOODS_PROHIBITED',
    'GOODS_NOT_ALLOWED_FOR_SERVICE',
  ]);
  const battery = input({ goods_categories: ['BATTERY'] });
  assert.equal(decide(candidate(), battery), null);
  assert.deepEqual(codes(decide(fast, battery)), ['UNSUPPORTED', 'GOODS_NOT_ALLOWED_FOR_SERVICE']);
  const ghtk = candidate({ carrier_code: 'GHTK' }, { code: 'GHTK_STANDARD' });
  assert.deepEqual(codes(decide(ghtk, input({ cod_amount_vnd: 20_000_001 }))), [
    'UNSUPPORTED',
    'COD_LIMIT_EXCEEDED',
  ]);
});

test('AC-AVL-01-05: only a carrier answer is AVAILABLE; a timeout is never UNSUPPORTED', async () => {
  const kinds = (o: ProbeOutcome) => {
    const v = fromProbe(o);
    return [v.availability, ...v.reasons.map((r) => r.code)];
  };
  assert.deepEqual(kinds({ kind: 'SUPPORTED' }), ['AVAILABLE']);
  assert.deepEqual(kinds({ kind: 'REJECTED' }), ['UNSUPPORTED', 'CARRIER_REJECTED']);
  assert.deepEqual(kinds({ kind: 'TIMEOUT' }), ['UNKNOWN_ERROR', 'CARRIER_TIMEOUT']);
  assert.deepEqual(kinds({ kind: 'PROVIDER_ERROR' }), ['UNKNOWN_ERROR', 'CARRIER_UNAVAILABLE']);
  assert.deepEqual(kinds({ kind: 'AUTH_ERROR' }), [
    'ACCOUNT_ACTION_REQUIRED',
    'ACCOUNT_AUTH_FAILED',
  ]);
  assert.deepEqual(kinds({ kind: 'NOT_CONNECTED' }), [
    'UNKNOWN_ERROR',
    'CARRIER_CHECK_UNAVAILABLE',
  ]);
  assert.deepEqual(kinds({ kind: 'bogus' } as unknown as ProbeOutcome), [
    'UNKNOWN_ERROR',
    'CARRIER_CHECK_UNAVAILABLE',
  ]);
  const req = probeRequest(candidate(), input());
  const hanging = { check: () => new Promise<void>(() => undefined) };
  assert.deepEqual(await probeWithDeadline(hanging, req, 20), { kind: 'TIMEOUT' });
  const throwing = {
    check: () => {
      throw new Error('socket hang up');
    },
  };
  assert.deepEqual(await probeWithDeadline(throwing, req, 20), { kind: 'PROVIDER_ERROR' });
  const unverified = candidate({ carrier_code: 'JT' }, { evidence_level: 'CONFIRMATION_REQUIRED' });
  assert.deepEqual(codes(decide(unverified, input())), [
    'UNKNOWN_ERROR',
    'PARTNER_CONFIRMATION_REQUIRED',
  ]);
  // D4: placeholder limits never override the matrix's partner-confirmation requirement.
  const heavy = input({ parcel: { weight_g: 1_000_000 } });
  assert.deepEqual(codes(decide(unverified, heavy)), [
    'UNKNOWN_ERROR',
    'PARTNER_CONFIRMATION_REQUIRED',
  ]);
});

test('AC-AVL-01-06: a result is bound to the exact account, service and inputs', () => {
  const base = inputHash(candidate(), input({ goods_categories: ['FOOD', 'GENERAL'] }));
  assert.match(base, /^[0-9a-f]{64}$/);
  assert.equal(base, inputHash(candidate(), input({ goods_categories: ['GENERAL', 'FOOD'] })));
  const variants = [
    inputHash(candidate({ id: '7f9c1f43-6f3c-4a55-9b7a-0a4a3c1d2e02' }), input()),
    inputHash(candidate({}, { code: 'GHN_FAST' }), input()),
    inputHash(candidate(), input({ cod_amount_vnd: 500_001 })),
    inputHash(candidate(), input({ parcel: { weight_g: 1200 } })),
    inputHash(candidate(), input({ destination: { province_code: '01', district_code: '001' } })),
    inputHash(candidate(), input()),
  ];
  assert.equal(new Set([base, ...variants]).size, variants.length + 1);
});
