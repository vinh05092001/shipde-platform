import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { CarrierQuoteClient, CarrierQuoteOption, QuotedOption } from './carrier-quote-client';
import { handoffEvidence } from './quote-handoff';
import { readQuoteOptions } from './quote-options';
import { compareQuotes, expiryMs } from './quote-comparison';
import { fanOutQuotes, type AccountQuoteResult } from './quote-fanout';
import type { QuoteAddress } from './quote-address';
import { quoteReliability } from './quote-reliability';
import { liveQuoteInput } from './quote-input';

/** FEAT-ADR-02 D10: these specs exercise the fan-out with every carrier's address resolved. */
const ids = { mapping_version: 'synthetic', province: 'P', district: 'D', ward: 'W' };
const everyCarrierMapped = {
  get: () => ({ ids: { origin: ids, destination: ids } }),
} as unknown as ReadonlyMap<string, QuoteAddress>;

test('reliability uses delivered / settled at the exact sample boundaries', () => {
  for (const [settled, level] of [
    [0, 'HIDDEN'],
    [29, 'HIDDEN'],
    [30, 'INDICATIVE'],
    [99, 'INDICATIVE'],
    [100, 'RANKABLE'],
  ] as const) {
    const delivered = Math.floor(settled / 2);
    assert.deepEqual(quoteReliability({ delivered, settled }), {
      metric: 'DELIVERY_SUCCESS_RATE',
      scope: 'SHOP_CARRIER',
      window_days: 30,
      delivered,
      settled,
      level,
      rate: settled < 30 ? null : delivered / settled,
    });
  }
});

const NOW = Date.parse('2026-12-04T03:00:00Z');
const sla = (min_days: number, max_days: number) => ({ min_days, max_days });
const option = (
  service_code: string,
  total_fee_vnd: number,
  sla_days: QuotedOption['sla_days'] = null,
  expires_at: string | null = null
): QuotedOption => ({ service_code, total_fee_vnd, sla_days, expires_at });
const result = (
  options: QuotedOption[],
  availability: AccountQuoteResult['availability'] = 'AVAILABLE'
): AccountQuoteResult => ({
  carrier_account_id: randomUUID(),
  carrier_code: 'GHN',
  availability,
  reason_code: availability === 'AVAILABLE' ? null : 'TIMEOUT',
  latency_ms: 10,
  options,
});
test('Task B preserves handoff evidence, stated VAT and normalized fee lines', () => {
  for (const flag of [true, false, undefined, 'separate'] as const) {
    const fees = [{ code: 'BASE_FREIGHT', amount_vnd: 100 }];
    if (flag === 'separate') fees.push({ code: 'VAT', amount_vnd: 7 });
    const [quoted] = readQuoteOptions(
      [
        {
          service_code: 'ECO',
          total_fee_vnd: flag === 'separate' ? 107 : 100,
          fees,
          ...(typeof flag === 'boolean' && { vat_included: flag }),
          pickup_window: {
            start_at: new Date(NOW + 1000).toISOString(),
            end_at: new Date(NOW + 2000).toISOString(),
          },
        },
      ],
      NOW
    )!;
    const evidence = handoffEvidence('GHN', quoted.normalized);
    assert.equal(evidence.handoff.delivery.status, 'UNVERIFIED');
    assert.deepEqual(evidence.fees, fees);
    assert.equal(evidence.vat_included, typeof flag === 'boolean' ? flag : null);
    assert.equal(evidence.handoff.pickup.status, 'CONFIRMED');
  }
  assert.equal(handoffEvidence('GHTK', undefined, false).handoff.delivery.status, 'NOT_SUPPORTED');
});

const badged = (c: ReturnType<typeof compareQuotes>) =>
  c.options.map((o) => [o.service_code, o.balanced_score, o.badges]);

test('AC-SEL-01-01 cheapest by total fee, fastest by guaranteed SLA, balanced by score', () => {
  const c = compareQuotes(
    [
      result([option('ECO', 20000, sla(4, 6)), option('STD', 30000, sla(2, 3))]),
      result([option('EXP', 50000, sla(1, 1)), option('NOSLA', 18000)]),
    ],
    NOW
  );
  // Fees 20k..50k and days 1..6 scale linearly: STD = 50*(20/30) + 50*(3/5) = 63.
  assert.deepEqual(badged(c), [
    ['ECO', 50, []],
    ['STD', 63, ['BALANCED']],
    ['EXP', 50, ['FASTEST']],
    ['NOSLA', null, ['CHEAPEST']],
  ]);
});

test('AC-SEL-01-01 ties are deterministic: lower fee, then shorter SLA, then carrier order', () => {
  const tie = compareQuotes(
    [result([option('A', 30000, sla(1, 3)), option('B', 20000, sla(2, 5))])],
    NOW
  );
  // Both score 50: the cheaper one is balanced.
  assert.deepEqual(badged(tie), [
    ['A', 50, ['FASTEST']],
    ['B', 50, ['CHEAPEST', 'BALANCED']],
  ]);
  const same = compareQuotes(
    [result([option('X', 25000, sla(1, 2)), option('Y', 25000, sla(0, 2)), option('Z', 25000)])],
    NOW
  );
  assert.deepEqual(badged(same), [
    ['X', 100, ['CHEAPEST', 'BALANCED']],
    ['Y', 100, ['FASTEST']],
    ['Z', null, []],
  ]);
});

test('AC-SEL-01-02 unavailable accounts and expired prices are never compared', () => {
  const c = compareQuotes(
    [
      result([option('LATE', 1000, sla(1, 1))], 'UNKNOWN_ERROR'),
      result([
        option('OLD', 2000, sla(1, 1), '2026-12-04T03:00:00Z'),
        option('BAD', 2000, sla(1, 1), 'not-a-date'),
        option('LIVE', 9000, null, '2026-12-04T03:00:01Z'),
      ]),
    ],
    NOW
  );
  assert.deepEqual(badged(c), [['LIVE', null, ['CHEAPEST']]]);
  assert.deepEqual(compareQuotes([], NOW).options, []);
  assert.equal(expiryMs('2016-12-31T23:59:60Z'), Date.parse('2017-01-01T00:00:00Z'));
});

test('AC-SEL-01-02 an expiry later than compared_at by under a millisecond stays comparable', () => {
  const at = Date.parse('2026-12-04T00:00:00.000Z');
  const c = compareQuotes(
    [
      result([
        option('SUB', 1000, sla(1, 1), '2026-12-04T00:00:00.0009Z'),
        option('TIE', 500, sla(1, 1), '2026-12-04T00:00:00.000000Z'),
        option('OFF', 500, sla(1, 1), '2026-12-04T07:00:00.0000+07:00'),
        option('EARLY', 2000, sla(2, 2), '2026-12-03T23:59:59.9999999Z'),
      ]),
    ],
    at
  );
  assert.deepEqual(badged(c), [['SUB', 100, ['CHEAPEST', 'FASTEST', 'BALANCED']]]);
});

test('AC-SEL-01-03 the fan-out keeps a valid SLA and rejects a malformed one', async () => {
  const request = liveQuoteInput({
    origin: { province_code: '79', district_code: '760', ward_code: '26734' },
    destination: { province_code: '01', district_code: '001', ward_code: '00001' },
    parcel: { weight_gram: 500, declared_value_vnd: 0 },
    cod_amount_vnd: 0,
  });
  const ask = async (sla_days: unknown) => {
    const opt = { service_code: 'STD', total_fee_vnd: 1, expires_at: null, sla_days };
    const client: CarrierQuoteClient = {
      quote: async () => ({ kind: 'QUOTED', options: [opt as CarrierQuoteOption] }),
    };
    const account = { id: randomUUID(), merchant_id: 'm', carrier_code: 'GHN', environment: 'x' };
    const limits = { accountTimeoutMs: 50, budgetMs: 80 };
    const [r] = await fanOutQuotes(
      client,
      [account as never],
      request,
      limits,
      Date.now(),
      everyCarrierMapped
    );
    return r;
  };
  assert.deepEqual((await ask(sla(1, 3))).options[0].sla_days, sla(1, 3));
  assert.equal((await ask(undefined)).options[0].sla_days, null);
  for (const bad of [sla(3, 1), sla(0, 61), sla(1.5, 2), { ...sla(1, 2), x: 1 }, '1-2', []]) {
    const r = await ask(bad);
    assert.deepEqual([r.availability, r.reason_code], ['UNKNOWN_ERROR', 'INVALID_RESPONSE']);
  }
});

test('AC-SEL-01-03 a throwing or shifting adapter field fails only its own account', async () => {
  const request = liveQuoteInput({
    origin: { province_code: '79', district_code: '760', ward_code: '26734' },
    destination: { province_code: '01', district_code: '001', ward_code: '00001' },
    parcel: { weight_gram: 500, declared_value_vnd: 0 },
    cod_amount_vnd: 0,
  });
  const boom = () => {
    throw new Error('getter');
  };
  const base = { service_code: 'STD', total_fee_vnd: 1, expires_at: null, sla_days: null };
  let reads = 0;
  const hostile: unknown[] = [
    ...['sla_days', 'service_code', 'total_fee_vnd', 'expires_at'].map((key) => ({
      kind: 'QUOTED',
      options: [Object.defineProperty({ ...base }, key, { get: boom, enumerable: true })],
    })),
    { kind: 'QUOTED', options: Object.defineProperty([], 0, { get: boom, enumerable: true }) },
    Object.defineProperty({}, 'kind', { get: boom }),
    Object.defineProperty({ kind: 'QUOTED' }, 'options', { get: boom }),
    // Valid when validated, malformed if read a second time: the first read must be the one kept.
    {
      kind: 'QUOTED',
      options: [
        Object.defineProperty({ ...base }, 'sla_days', {
          get: () => (reads++ === 0 ? sla(1, 2) : sla(5, 1)),
          enumerable: true,
        }),
      ],
    },
  ];
  for (const outcome of hostile) {
    reads = 0;
    const good = { id: randomUUID(), merchant_id: 'm', carrier_code: 'GHN', environment: 'x' };
    const bad = { id: randomUUID(), merchant_id: 'm', carrier_code: 'GHTK', environment: 'x' };
    const client: CarrierQuoteClient = {
      quote: async (a) =>
        a.id === bad.id
          ? (outcome as never)
          : { kind: 'QUOTED', options: [{ ...base, sla_days: sla(1, 3) }] },
    };
    const limits = { accountTimeoutMs: 50, budgetMs: 80 };
    const results = await fanOutQuotes(
      client,
      [good, bad] as never,
      request,
      limits,
      Date.now(),
      everyCarrierMapped
    );
    const [ok, hit] = results;
    assert.equal(ok.availability, 'AVAILABLE');
    assert.deepEqual(ok.options[0].sla_days, sla(1, 3));
    if (reads) {
      assert.equal(reads, 1, 'sla_days is read once');
      assert.deepEqual(hit.options[0].sla_days, sla(1, 2));
      continue;
    }
    assert.deepEqual([hit.availability, hit.reason_code], ['UNKNOWN_ERROR', 'INVALID_RESPONSE']);
    assert.deepEqual(hit.options, []);
  }
});

test('AC-SEL-01-04 history is reported unavailable and never changes a badge', () => {
  const c = compareQuotes([result([option('STD', 30000, sla(1, 2))])], NOW);
  assert.deepEqual(c.history, { available: false, reason_code: 'PERFORMANCE_SOURCE_UNAVAILABLE' });
  assert.deepEqual(
    c.options.map((o) => o.historical_performance),
    [null]
  );
  assert.deepEqual(c.options[0].badges, ['CHEAPEST', 'FASTEST', 'BALANCED']);
});
