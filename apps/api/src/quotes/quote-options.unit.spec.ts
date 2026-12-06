import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import {
  FEE_CATALOG_REVISION,
  MAX_QUOTE_TTL_MS,
  PLATFORM_QUOTE_TTL_MS,
} from '../quote-normalization/quote-normalizer';
import type { CarrierQuoteClient, CarrierQuoteOutcome, QuoteAccount } from './carrier-quote-client';
import type { QuoteAddress } from './quote-address';
import { compareQuotes } from './quote-comparison';
import { fanOutQuotes, type AccountQuoteResult } from './quote-fanout';
import { liveQuoteInput } from './quote-input';
import { decideRoute } from './routing-decision';

const ids = { mapping_version: 'synthetic', province: 'P', district: 'D', ward: 'W' };
const everyCarrierMapped = {
  get: () => ({ ids: { origin: ids, destination: ids } }),
} as unknown as ReadonlyMap<string, QuoteAddress>;

const request = liveQuoteInput({
  origin: { province_code: '79', district_code: '760', ward_code: '26734' },
  destination: { province_code: '01', district_code: '001', ward_code: '00001' },
  parcel: { weight_gram: 500, declared_value_vnd: 200000 },
  cod_amount_vnd: 150000,
});

const account = (carrier_code: QuoteAccount['carrier_code'] = 'GHN'): QuoteAccount => ({
  id: randomUUID(),
  merchant_id: randomUUID(),
  carrier_code,
  environment: 'sandbox',
});

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    for (const inner of Object.values(value)) deepFreeze(inner);
    Object.freeze(value);
  }
  return value;
}

const d2Option = (overrides: Record<string, unknown> = {}) => ({
  service_code: 'GHN_STANDARD',
  fees: [
    { code: 'INSURANCE_FEE', amount_vnd: 5000 },
    { code: 'COD_FEE', amount_vnd: 10000 },
    { code: 'VAT', amount_vnd: 6400 },
    { code: 'BASE_FREIGHT', amount_vnd: 45000 },
    { code: 'REMOTE_AREA_SURCHARGE', amount_vnd: 4000 },
  ],
  total_fee_vnd: 70400,
  estimated_delivery_at: '2026-12-08T17:00:00+07:00',
  sla_days: { min_days: 1, max_days: 2 },
  pickup_window: { start_at: '2026-12-06T14:00:00+07:00', end_at: '2026-12-06T18:00:00+07:00' },
  expires_at: '2026-12-06T10:30:00+07:00',
  ...overrides,
});

async function runOne(
  outcome: CarrierQuoteOutcome,
  serviceCodes: string[] | null = null,
  startedAt = Date.now()
): Promise<AccountQuoteResult> {
  const a = account();
  const client: CarrierQuoteClient = { quote: async () => outcome };
  const [res] = await fanOutQuotes(
    client,
    [a],
    { ...request, service_codes: serviceCodes },
    { accountTimeoutMs: 500, budgetMs: 1000 },
    startedAt,
    everyCarrierMapped
  );
  return res;
}

test('AC-QTE-02-06 normalizes D2 options at answer receipt with catalog order, VAT, SLA, window and real expiry', async (t) => {
  const T0 = Date.parse('2026-12-06T03:00:00.000Z');
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: T0 });

  const rawFull = deepFreeze(d2Option());
  const rawSnapshot = structuredClone(rawFull);

  // Carrier answers 250ms after request start -> receipt time is T0 + 250ms.
  const a = account('GHN');
  const client: CarrierQuoteClient = {
    quote: () =>
      new Promise((resolve) =>
        setTimeout(
          () =>
            resolve({
              kind: 'QUOTED',
              options: [
                rawFull as never,
                // Minimal D2 option: no VAT flag, no SLA, no window, no provider expiry.
                {
                  service_code: 'GHN_ECO',
                  fees: [{ code: 'BASE_FREIGHT', amount_vnd: 22000 }],
                  total_fee_vnd: 22000,
                } as never,
                // VAT included + far-future provider expiry (>24h -> capped by PLATFORM_POLICY).
                {
                  service_code: 'GHN_INC',
                  fees: [{ code: 'BASE_FREIGHT', amount_vnd: 33000 }],
                  total_fee_vnd: 33000,
                  vat_included: true,
                  expires_at: '2027-01-01T00:00:00Z',
                } as never,
                // VAT excluded + already-past provider expiry -> state EXPIRED.
                {
                  service_code: 'GHN_STALE',
                  fees: [{ code: 'BASE_FREIGHT', amount_vnd: 19000 }],
                  total_fee_vnd: 19000,
                  vat_included: false,
                  expires_at: '2026-12-06T02:59:59Z',
                } as never,
              ],
            }),
          250
        )
      ),
  };

  const pending = fanOutQuotes(
    client,
    [a],
    request,
    { accountTimeoutMs: 1000, budgetMs: 2000 },
    T0,
    everyCarrierMapped
  );
  await Promise.resolve();
  await Promise.resolve();
  t.mock.timers.tick(250);
  const [res] = await pending;

  assert.deepEqual(rawFull, rawSnapshot, 'raw adapter option is never mutated (BR-QTE-01)');
  assert.equal(res.availability, 'AVAILABLE');
  assert.equal(res.reason_code, null);
  assert.equal(res.latency_ms, 250);
  assert.equal(res.options.length, 4);

  const receivedAt = T0 + 250;
  const receivedIso = new Date(receivedAt).toISOString();

  // 1. Full D2 option with SEPARATE VAT, SLA, pickup window and provider expiry.
  const [full, eco, inc, stale] = res.options;
  assert.equal(full.service_code, 'GHN_STANDARD');
  assert.equal(full.total_fee_vnd, 70400);
  assert.equal(full.expires_at, '2026-12-06T03:30:00.000Z');
  assert.deepEqual(full.sla_days, { min_days: 1, max_days: 2 });
  assert.ok(full.normalized, 'normalized breakdown is attached');
  assert.deepEqual(full.normalized, {
    service_code: 'GHN_STANDARD',
    fee_catalog_revision: FEE_CATALOG_REVISION,
    components: [
      { code: 'BASE_FREIGHT', category: 'BASE', amount_vnd: 45000, vat_applicable: true },
      {
        code: 'REMOTE_AREA_SURCHARGE',
        category: 'SURCHARGE',
        amount_vnd: 4000,
        vat_applicable: true,
      },
      { code: 'COD_FEE', category: 'COD', amount_vnd: 10000, vat_applicable: true },
      { code: 'INSURANCE_FEE', category: 'INSURANCE', amount_vnd: 5000, vat_applicable: true },
      { code: 'VAT', category: 'VAT', amount_vnd: 6400, vat_applicable: false },
    ],
    subtotal_excl_vat_vnd: 64000,
    vat: { state: 'SEPARATE', amount_vnd: 6400 },
    total_payable_vnd: 70400,
    sla: {
      estimated_delivery_at: '2026-12-08T10:00:00.000Z',
      min_days: 1,
      max_days: 2,
    },
    pickup_window: {
      start_at: '2026-12-06T07:00:00.000Z',
      end_at: '2026-12-06T11:00:00.000Z',
    },
    received_at: receivedIso,
    expires_at: '2026-12-06T03:30:00.000Z',
    expiry_source: 'PROVIDER',
    state: 'AVAILABLE',
  });

  // 2. Minimal D2 option: never invents VAT, SLA, pickup window, or provider expiry.
  const policyExpiry = new Date(receivedAt + PLATFORM_QUOTE_TTL_MS).toISOString();
  assert.equal(eco.total_fee_vnd, 22000);
  assert.equal(eco.expires_at, policyExpiry);
  assert.equal(eco.sla_days, null);
  assert.deepEqual(eco.normalized, {
    service_code: 'GHN_ECO',
    fee_catalog_revision: FEE_CATALOG_REVISION,
    components: [
      { code: 'BASE_FREIGHT', category: 'BASE', amount_vnd: 22000, vat_applicable: true },
    ],
    subtotal_excl_vat_vnd: null,
    vat: { state: 'UNKNOWN', amount_vnd: null },
    total_payable_vnd: 22000,
    sla: { estimated_delivery_at: null, min_days: null, max_days: null },
    pickup_window: null,
    received_at: receivedIso,
    expires_at: policyExpiry,
    expiry_source: 'PLATFORM_POLICY',
    state: 'AVAILABLE',
  });

  // 3. VAT INCLUDED (never back-computes amount) + capped expiry at receivedAt + 24h.
  const cappedExpiry = new Date(receivedAt + MAX_QUOTE_TTL_MS).toISOString();
  assert.equal(inc.expires_at, cappedExpiry);
  assert.deepEqual(inc.normalized?.vat, { state: 'INCLUDED', amount_vnd: null });
  assert.equal(inc.normalized?.subtotal_excl_vat_vnd, null);
  assert.equal(inc.normalized?.expiry_source, 'PLATFORM_POLICY');
  assert.equal(inc.normalized?.state, 'AVAILABLE');

  // 4. VAT EXCLUDED (subtotal known) + already-past provider expiry -> state EXPIRED.
  assert.equal(stale.expires_at, '2026-12-06T02:59:59.000Z');
  assert.deepEqual(stale.normalized?.vat, { state: 'EXCLUDED', amount_vnd: null });
  assert.equal(stale.normalized?.subtotal_excl_vat_vnd, 19000);
  assert.equal(stale.normalized?.expiry_source, 'PROVIDER');
  assert.equal(stale.normalized?.state, 'EXPIRED');
});

test('AC-QTE-02-07 preserves legacy partial options without inventing breakdown, VAT, window or expiry', async () => {
  const res = await runOne({
    kind: 'QUOTED',
    options: [
      { service_code: 'LEGACY_STD', total_fee_vnd: 28000, expires_at: null },
      {
        service_code: 'LEGACY_EXP',
        total_fee_vnd: 42000,
        expires_at: '2026-12-06T12:00:00Z',
        sla_days: { min_days: 1, max_days: 2 },
      },
    ],
  });
  assert.equal(res.availability, 'AVAILABLE');
  assert.deepEqual(res.options, [
    { service_code: 'LEGACY_STD', total_fee_vnd: 28000, expires_at: null, sla_days: null },
    {
      service_code: 'LEGACY_EXP',
      total_fee_vnd: 42000,
      expires_at: '2026-12-06T12:00:00Z',
      sla_days: { min_days: 1, max_days: 2 },
    },
  ]);
  assert.equal('normalized' in res.options[0], false);
  assert.equal('normalized' in res.options[1], false);

  // service_codes filter applies cleanly to both normalized and legacy options.
  const filtered = await runOne(
    {
      kind: 'QUOTED',
      options: [
        d2Option() as never,
        { service_code: 'OTHER', total_fee_vnd: 10000, expires_at: null },
      ],
    },
    ['GHN_STANDARD']
  );
  assert.equal(filtered.availability, 'AVAILABLE');
  assert.equal(filtered.options.length, 1);
  assert.equal(filtered.options[0].service_code, 'GHN_STANDARD');
  assert.ok(filtered.options[0].normalized);
});

test('AC-QTE-02-08 distinguishes missing info from invalid explicit payloads and isolates hostile accounts', async () => {
  const getterD2 = d2Option();
  Object.defineProperty(getterD2, 'total_fee_vnd', { get: () => 70400, enumerable: true });

  const sparseFees = d2Option();
  (sparseFees.fees as unknown[]).length = 7;

  const inherited = Object.assign(Object.create({ leaked: true }) as object, d2Option());
  const tooMany = Array.from({ length: 33 }, (_, i) => ({
    service_code: `SVC_${i}`,
    fees: [{ code: 'BASE_FREIGHT', amount_vnd: 10000 }],
    total_fee_vnd: 10000,
  }));

  const invalidOutcomes: Array<[string, CarrierQuoteOutcome]> = [
    [
      'explicit fees: null on otherwise legacy option',
      {
        kind: 'QUOTED',
        options: [
          { service_code: 'STD', total_fee_vnd: 20000, expires_at: null, fees: null } as never,
        ],
      },
    ],
    [
      'explicit empty fees array',
      {
        kind: 'QUOTED',
        options: [
          { service_code: 'STD', total_fee_vnd: 20000, expires_at: null, fees: [] } as never,
        ],
      },
    ],
    [
      'explicit vat_included without fees',
      {
        kind: 'QUOTED',
        options: [
          {
            service_code: 'STD',
            total_fee_vnd: 20000,
            expires_at: null,
            vat_included: true,
          } as never,
        ],
      },
    ],
    [
      'explicit vat_included: null with fees',
      {
        kind: 'QUOTED',
        options: [
          {
            service_code: 'STD',
            fees: [{ code: 'BASE_FREIGHT', amount_vnd: 20000 }],
            total_fee_vnd: 20000,
            vat_included: null,
          } as never,
        ],
      },
    ],
    [
      'explicit pickup_window without fees',
      {
        kind: 'QUOTED',
        options: [
          {
            service_code: 'STD',
            total_fee_vnd: 20000,
            expires_at: null,
            pickup_window: {
              start_at: '2026-12-06T07:00:00Z',
              end_at: '2026-12-06T11:00:00Z',
            },
          } as never,
        ],
      },
    ],
    [
      'explicit estimated_delivery_at without fees',
      {
        kind: 'QUOTED',
        options: [
          {
            service_code: 'STD',
            total_fee_vnd: 20000,
            expires_at: null,
            estimated_delivery_at: '2026-12-08T10:00:00Z',
          } as never,
        ],
      },
    ],
    [
      'fee sum mismatch against total_fee_vnd',
      { kind: 'QUOTED', options: [d2Option({ total_fee_vnd: 70401 }) as never] },
    ],
    [
      'contradictory VAT line and vat_included flag',
      { kind: 'QUOTED', options: [d2Option({ vat_included: true }) as never] },
    ],
    [
      'fractional VND fee',
      {
        kind: 'QUOTED',
        options: [
          {
            service_code: 'STD',
            fees: [{ code: 'BASE_FREIGHT', amount_vnd: 20000.5 }],
            total_fee_vnd: 20000.5,
          } as never,
        ],
      },
    ],
    [
      'total_payable_vnd exceeding live-quote ceiling 1e9',
      {
        kind: 'QUOTED',
        options: [
          {
            service_code: 'STD',
            fees: [{ code: 'BASE_FREIGHT', amount_vnd: 1_000_000_001 }],
            total_fee_vnd: 1_000_000_001,
          } as never,
        ],
      },
    ],
    [
      'service_code with dot outside live-quote CODE pattern',
      { kind: 'QUOTED', options: [d2Option({ service_code: 'GHN.STD' }) as never] },
    ],
    [
      'unknown raw provider key on D2 option',
      { kind: 'QUOTED', options: [d2Option({ raw_provider_token: 'SECRET-TOKEN' }) as never] },
    ],
    [
      'unknown raw provider key on legacy option',
      {
        kind: 'QUOTED',
        options: [
          {
            service_code: 'STD',
            total_fee_vnd: 20000,
            expires_at: null,
            raw_provider_payload: { secret: 'SECRET-TOKEN' },
          } as never,
        ],
      },
    ],
    [
      'inverted pickup_window',
      {
        kind: 'QUOTED',
        options: [
          d2Option({
            pickup_window: {
              start_at: '2026-12-06T12:00:00Z',
              end_at: '2026-12-06T11:00:00Z',
            },
          }) as never,
        ],
      },
    ],
    [
      'invalid date-only expires_at',
      { kind: 'QUOTED', options: [d2Option({ expires_at: '2026-12-06' }) as never] },
    ],
    ['getter on D2 option', { kind: 'QUOTED', options: [getterD2 as never] }],
    ['sparse fees array', { kind: 'QUOTED', options: [sparseFees as never] }],
    ['inherited prototype on D2 option', { kind: 'QUOTED', options: [inherited as never] }],
    ['more than 32 options', { kind: 'QUOTED', options: tooMany as never }],
    [
      'one bad option alongside one good option fails the whole account',
      {
        kind: 'QUOTED',
        options: [d2Option() as never, d2Option({ total_fee_vnd: 99999 }) as never],
      },
    ],
  ];

  for (const [label, badOutcome] of invalidOutcomes) {
    const good = account('GHN');
    const bad = account('GHTK');
    const client: CarrierQuoteClient = {
      quote: async (a) =>
        a.id === bad.id ? badOutcome : { kind: 'QUOTED', options: [d2Option() as never] },
    };
    const [okRes, badRes] = await fanOutQuotes(
      client,
      [good, bad],
      request,
      { accountTimeoutMs: 500, budgetMs: 1000 },
      Date.now(),
      everyCarrierMapped
    );
    assert.equal(okRes.availability, 'AVAILABLE', `good account stays available: ${label}`);
    assert.ok(okRes.options[0].normalized, `good account keeps normalized breakdown: ${label}`);
    assert.deepEqual(
      [badRes.availability, badRes.reason_code, badRes.options],
      ['UNKNOWN_ERROR', 'INVALID_RESPONSE', []],
      `bad account fails closed: ${label}`
    );
    assert.ok(!JSON.stringify(badRes).includes('SECRET-TOKEN'), `no raw data leaked: ${label}`);
  }
});

test('AC-QTE-02-09 comparison and routing reuse quoteState on normalized options and preserve ranked semantics', async (t) => {
  const T0 = Date.parse('2026-12-06T03:00:00.000Z');
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: T0 });

  const ghn = account('GHN');
  const ghtk = account('GHTK');
  const client: CarrierQuoteClient = {
    quote: async (a) =>
      a.id === ghn.id
        ? {
            kind: 'QUOTED',
            options: [
              // Already expired at receipt -> normalized.state = EXPIRED, must never be compared/routed.
              {
                service_code: 'CHEAP_EXPIRED',
                fees: [{ code: 'BASE_FREIGHT', amount_vnd: 5000 }],
                total_fee_vnd: 5000,
                sla_days: { min_days: 1, max_days: 1 },
                expires_at: '2026-12-06T03:00:00.000Z',
              } as never,
              // Expires 5 seconds after T0 -> valid at T0, expired at T0 + 5000ms.
              {
                service_code: 'SHORT_LIVED',
                fees: [{ code: 'BASE_FREIGHT', amount_vnd: 12000 }],
                total_fee_vnd: 12000,
                sla_days: { min_days: 1, max_days: 1 },
                expires_at: '2026-12-06T03:00:05.000Z',
              } as never,
              // Platform policy (+15m) -> valid at T0 + 5000ms, expired at T0 + 15m.
              {
                service_code: 'ECO_POLICY',
                fees: [
                  { code: 'BASE_FREIGHT', amount_vnd: 20000 },
                  { code: 'COD_FEE', amount_vnd: 2000 },
                ],
                total_fee_vnd: 22000,
                sla_days: { min_days: 3, max_days: 4 },
              } as never,
            ],
          }
        : {
            kind: 'QUOTED',
            options: [
              {
                service_code: 'FAST_STD',
                fees: [
                  { code: 'BASE_FREIGHT', amount_vnd: 30000 },
                  { code: 'VAT', amount_vnd: 3000 },
                ],
                total_fee_vnd: 33000,
                sla_days: { min_days: 1, max_days: 2 },
                expires_at: '2026-12-06T04:00:00.000Z',
              } as never,
            ],
          },
  };

  const results = await fanOutQuotes(
    client,
    [ghn, ghtk],
    request,
    { accountTimeoutMs: 500, budgetMs: 1000 },
    T0,
    everyCarrierMapped
  );

  // At T0: CHEAP_EXPIRED is excluded; SHORT_LIVED, ECO_POLICY, FAST_STD are eligible.
  const atT0 = compareQuotes(results, T0);
  assert.deepEqual(
    atT0.options.map((o) => o.service_code),
    ['SHORT_LIVED', 'ECO_POLICY', 'FAST_STD']
  );

  // At T0 + 5000ms: SHORT_LIVED also expires; ECO_POLICY is CHEAPEST (22000), FAST_STD is FASTEST (1-2d).
  const atT5 = compareQuotes(results, T0 + 5000);
  assert.deepEqual(
    atT5.options.map((o) => [o.service_code, o.total_fee_vnd, o.badges]),
    [
      ['ECO_POLICY', 22000, ['CHEAPEST', 'BALANCED']],
      ['FAST_STD', 33000, ['FASTEST']],
    ]
  );

  // Override naming an expired normalized option is REJECTED with OPTION_NOT_ELIGIBLE.
  const routed = decideRoute(atT5.options, 'CHEAPEST', {
    carrier_account_id: ghn.id,
    service_code: 'CHEAP_EXPIRED',
  });
  assert.equal(routed.source, 'POLICY');
  assert.equal(routed.selected?.service_code, 'ECO_POLICY');
  assert.deepEqual(routed.override, {
    carrier_account_id: ghn.id,
    service_code: 'CHEAP_EXPIRED',
    status: 'REJECTED',
    reason_code: 'OPTION_NOT_ELIGIBLE',
  });

  // At T0 + 15m: ECO_POLICY (platform policy) has expired; only FAST_STD remains.
  const atT15m = compareQuotes(results, T0 + PLATFORM_QUOTE_TTL_MS);
  assert.deepEqual(
    atT15m.options.map((o) => o.service_code),
    ['FAST_STD']
  );
});
