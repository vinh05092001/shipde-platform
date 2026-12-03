import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  MAX_QUOTE_TTL_MS,
  PLATFORM_QUOTE_TTL_MS,
  normalizeCarrierQuote,
  quoteState,
  type NormalizedQuote,
} from './quote-normalizer';

const RECEIVED = Date.parse('2026-12-03T03:00:00.000Z');

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    for (const inner of Object.values(value)) deepFreeze(inner);
    Object.freeze(value);
  }
  return value;
}

function rawQuote(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    service_code: 'GHN_STANDARD',
    fees: [
      { code: 'INSURANCE_FEE', amount_vnd: 5000 },
      { code: 'COD_FEE', amount_vnd: 10000 },
      { code: 'VAT', amount_vnd: 6400 },
      { code: 'BASE_FREIGHT', amount_vnd: 45000 },
      { code: 'REMOTE_AREA_SURCHARGE', amount_vnd: 4000 },
    ],
    total_fee_vnd: 70400,
    estimated_delivery_at: '2026-12-05T17:00:00+07:00',
    sla_days: { min_days: 1, max_days: 2 },
    pickup_window: { start_at: '2026-12-03T14:00:00+07:00', end_at: '2026-12-03T18:00:00+07:00' },
    expires_at: '2026-12-03T10:30:00.5+07:00',
    ...overrides,
  };
}

function normalized(raw: unknown): NormalizedQuote {
  const result = normalizeCarrierQuote(raw, { receivedAtMs: RECEIVED });
  assert.equal(result.ok, true, JSON.stringify(result));
  return (result as { ok: true; quote: NormalizedQuote }).quote;
}

function rejectedField(raw: unknown): string {
  const result = normalizeCarrierQuote(raw, { receivedAtMs: RECEIVED });
  assert.equal(result.ok, false, 'expected INVALID_RESPONSE');
  const failure = result as { ok: false; reason_code: string; field: string };
  assert.equal(failure.reason_code, 'INVALID_RESPONSE');
  return failure.field;
}

test('AC-QTE-02-01 components, VAT, SLA, pickup window and expiry are normalized; raw stays untouched', () => {
  const raw = deepFreeze(rawQuote());
  const before = structuredClone(raw);
  const quote = normalized(raw);

  assert.deepEqual(raw, before);
  assert.deepEqual(
    quote.components.map((c) => [c.code, c.category, c.amount_vnd, c.vat_applicable]),
    [
      ['BASE_FREIGHT', 'BASE', 45000, true],
      ['REMOTE_AREA_SURCHARGE', 'SURCHARGE', 4000, true],
      ['COD_FEE', 'COD', 10000, true],
      ['INSURANCE_FEE', 'INSURANCE', 5000, true],
      ['VAT', 'VAT', 6400, false],
    ]
  );
  assert.equal(quote.fee_catalog_revision, 'CATALOG-2026-10-31');
  assert.equal(quote.subtotal_excl_vat_vnd, 64000);
  assert.deepEqual(quote.vat, { state: 'SEPARATE', amount_vnd: 6400 });
  assert.equal(quote.total_payable_vnd, 70400);
  assert.deepEqual(quote.sla, {
    estimated_delivery_at: '2026-12-05T10:00:00.000Z',
    min_days: 1,
    max_days: 2,
  });
  assert.deepEqual(quote.pickup_window, {
    start_at: '2026-12-03T07:00:00.000Z',
    end_at: '2026-12-03T11:00:00.000Z',
  });
  assert.equal(quote.expires_at, '2026-12-03T03:30:00.500Z');
  assert.equal(quote.expiry_source, 'PROVIDER');
  assert.equal(quote.received_at, '2026-12-03T03:00:00.000Z');
  assert.ok(
    Object.isFrozen(quote) && Object.isFrozen(quote.components[0]) && Object.isFrozen(quote.vat)
  );

  const bare = normalized({
    service_code: 'X',
    fees: [{ code: 'BASE_FREIGHT', amount_vnd: 0 }],
    total_fee_vnd: 0,
  });
  assert.deepEqual(bare.sla, { estimated_delivery_at: null, min_days: null, max_days: null });
  assert.equal(bare.pickup_window, null);
});

test('AC-QTE-02-02 VAT state is SEPARATE, INCLUDED, EXCLUDED or UNKNOWN, never guessed', () => {
  const noVatLine = (extra: Record<string, unknown>) =>
    rawQuote({
      fees: [{ code: 'BASE_FREIGHT', amount_vnd: 22000 }],
      total_fee_vnd: 22000,
      ...extra,
    });
  assert.deepEqual(normalized(noVatLine({ vat_included: true })).vat, {
    state: 'INCLUDED',
    amount_vnd: null,
  });
  assert.deepEqual(normalized(noVatLine({ vat_included: false })).vat, {
    state: 'EXCLUDED',
    amount_vnd: null,
  });
  const unknown = normalized(noVatLine({}));
  assert.deepEqual(unknown.vat, { state: 'UNKNOWN', amount_vnd: null });
  assert.equal(unknown.subtotal_excl_vat_vnd, null);
  assert.equal(normalized(noVatLine({ vat_included: false })).subtotal_excl_vat_vnd, 22000);
  assert.equal(normalized(noVatLine({ vat_included: true })).subtotal_excl_vat_vnd, null);
  assert.equal(rejectedField(rawQuote({ vat_included: true })), 'vat_included');
  assert.equal(rejectedField(noVatLine({ vat_included: 'yes' })), 'vat_included');
});

test('AC-QTE-02-03 expiry comes from the provider or platform policy, and a quote expires on time', () => {
  const policy = normalized(rawQuote({ expires_at: null }));
  assert.equal(policy.expires_at, new Date(RECEIVED + PLATFORM_QUOTE_TTL_MS).toISOString());
  assert.equal(policy.expiry_source, 'PLATFORM_POLICY');
  assert.equal(normalized(rawQuote({ expires_at: undefined })).expiry_source, 'PLATFORM_POLICY');

  const capped = normalized(rawQuote({ expires_at: '2027-01-01T00:00:00Z' }));
  assert.equal(capped.expires_at, new Date(RECEIVED + MAX_QUOTE_TTL_MS).toISOString());
  assert.equal(capped.expiry_source, 'PLATFORM_POLICY');

  const provider = normalized(rawQuote());
  const expiry = Date.parse(provider.expires_at);
  assert.equal(quoteState(provider, expiry - 1), 'AVAILABLE');
  assert.equal(quoteState(provider, expiry), 'EXPIRED');
  assert.equal(quoteState(provider, Number.NaN), 'EXPIRED');

  const stale = normalized(rawQuote({ expires_at: '2026-12-03T02:59:59Z' }));
  assert.equal(stale.expiry_source, 'PROVIDER');
  assert.equal(quoteState(stale, RECEIVED), 'EXPIRED');

  assert.throws(() => normalizeCarrierQuote(rawQuote(), { receivedAtMs: 1.5 }), TypeError);
});

test('AC-QTE-02-04 malformed carrier answers are INVALID_RESPONSE naming only the field', () => {
  const fees = (list: unknown[], total: unknown = 45000) =>
    rawQuote({ fees: list, total_fee_vnd: total, vat_included: true });
  const base = { code: 'BASE_FREIGHT', amount_vnd: 45000 };
  const cases: Array<[unknown, string]> = [
    [null, '$'],
    [[], '$'],
    [rawQuote({ total_fee_vnd: 70401 }), 'total_fee_vnd'],
    [rawQuote({ merchant_id: 'x' }), '$'],
    [rawQuote({ service_code: '<script>' }), 'service_code'],
    [rawQuote({ service_code: 7 }), 'service_code'],
    [fees([{ code: 'BASE_FREIGHT', amount_vnd: 45000.5 }], 45000.5), 'fees[0].amount_vnd'],
    [fees([{ code: 'BASE_FREIGHT', amount_vnd: -1 }], -1), 'fees[0].amount_vnd'],
    [fees([{ code: 'BASE_FREIGHT', amount_vnd: '45000' }]), 'fees[0].amount_vnd'],
    [fees([base, { code: 'TIP', amount_vnd: 0 }]), 'fees[1].code'],
    [fees([base, { code: 'BASE_FREIGHT', amount_vnd: 0 }]), 'fees[1].code'],
    [fees([{ code: 'COD_FEE', amount_vnd: 45000 }]), 'fees'],
    [fees([]), 'fees'],
    [fees([{ ...base, note: 'x' }]), 'fees[0]'],
    [rawQuote({ fees: 'BASE_FREIGHT' }), 'fees'],
    [rawQuote({ expires_at: '2026-02-30T00:00:00Z' }), 'expires_at'],
    [rawQuote({ expires_at: '2026-12-31T23:59:60Z' }), 'expires_at'],
    [rawQuote({ expires_at: '2026-12-03' }), 'expires_at'],
    [rawQuote({ expires_at: '2026-12-03T10:00:00+24:00' }), 'expires_at'],
    [rawQuote({ estimated_delivery_at: 1764730800000 }), 'estimated_delivery_at'],
    [
      rawQuote({
        pickup_window: { start_at: '2026-12-03T18:00:00Z', end_at: '2026-12-03T18:00:00Z' },
      }),
      'pickup_window',
    ],
    [rawQuote({ pickup_window: { start_at: '2026-12-03T18:00:00Z' } }), 'pickup_window.end_at'],
    [rawQuote({ sla_days: { min_days: 3, max_days: 2 } }), 'sla_days'],
    [rawQuote({ sla_days: { min_days: 0, max_days: 1.5 } }), 'sla_days.max_days'],
  ];
  for (const [raw, field] of cases) {
    assert.equal(rejectedField(raw), field, JSON.stringify(raw));
  }

  const accessor = rawQuote();
  Object.defineProperty(accessor, 'total_fee_vnd', { get: () => 70400, enumerable: true });
  assert.equal(rejectedField(accessor), 'total_fee_vnd');
  const inherited = Object.assign(Object.create({ polluted: true }) as object, rawQuote());
  assert.equal(rejectedField(inherited), '$');
  const sparse = rawQuote();
  (sparse.fees as unknown[]).length = 7;
  assert.equal(rejectedField(sparse), 'fees');
});

test('AC-QTE-02-05 sums stay exact integer VND and fail closed past the safe range', () => {
  const big = Number.MAX_SAFE_INTEGER;
  const field = rejectedField(
    rawQuote({
      fees: [
        { code: 'BASE_FREIGHT', amount_vnd: big },
        { code: 'SURCHARGE', amount_vnd: 2 },
      ],
      total_fee_vnd: big,
      vat_included: true,
    })
  );
  assert.equal(field, 'total_fee_vnd');
  const edge = normalized(
    rawQuote({
      fees: [{ code: 'BASE_FREIGHT', amount_vnd: big }],
      total_fee_vnd: big,
      vat_included: false,
    })
  );
  assert.equal(edge.total_payable_vnd, big);
});
