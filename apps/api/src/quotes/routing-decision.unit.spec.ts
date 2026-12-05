import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import type { QuotedOption } from './carrier-quote-client';
import { compareQuotes } from './quote-comparison';
import type { AccountQuoteResult } from './quote-fanout';
import { decideRoute, type RoutingDecision } from './routing-decision';
import { routingDecisionInput } from './routing-input';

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
const order = (d: RoutingDecision) =>
  [d.selected, ...d.fallback].map((o) => o?.service_code ?? null);

// Fees 18k..50k; ECO 4-6 days, STD 2-3, EXP 1-1, NOSLA none (the SEL-01 AC-01 fixture).
const answers = [
  result([option('ECO', 20000, sla(4, 6)), option('STD', 30000, sla(2, 3))]),
  result([option('EXP', 50000, sla(1, 1)), option('NOSLA', 18000)]),
];
const { options } = compareQuotes(answers, NOW);

test('AC-SEL-03-01 each policy selects its SEL-01 badge holder and ranks a full fallback chain', () => {
  const cheapest = decideRoute(options, 'CHEAPEST', null);
  assert.deepEqual(order(cheapest), ['NOSLA', 'ECO', 'STD', 'EXP']);
  assert.deepEqual(
    [cheapest.source, cheapest.override, cheapest.reason_code],
    ['POLICY', null, null]
  );
  // Options without an SLA can never be fastest or balanced: they fall back last, by fee.
  assert.deepEqual(order(decideRoute(options, 'FASTEST', null)), ['EXP', 'STD', 'ECO', 'NOSLA']);
  assert.deepEqual(order(decideRoute(options, 'BALANCED', null)), ['STD', 'ECO', 'EXP', 'NOSLA']);
  for (const [strategy, badge] of [
    ['CHEAPEST', 'CHEAPEST'],
    ['FASTEST', 'FASTEST'],
    ['BALANCED', 'BALANCED'],
  ] as const) {
    assert.ok(decideRoute(options, strategy, null).selected?.badges.includes(badge), strategy);
  }
});

test('AC-SEL-03-02 ties and input order give the same decision every time', () => {
  const tied = compareQuotes(
    [result([option('X', 25000, sla(1, 2)), option('Y', 25000, sla(0, 2)), option('Z', 25000)])],
    NOW
  ).options;
  assert.deepEqual(order(decideRoute(tied, 'CHEAPEST', null)), ['X', 'Y', 'Z']);
  assert.deepEqual(order(decideRoute(tied, 'FASTEST', null)), ['Y', 'X', 'Z']);
  const first = decideRoute(options, 'BALANCED', null);
  assert.deepEqual(decideRoute(options, 'BALANCED', null), first);
  assert.equal(options.length, 4, 'the comparison options are not reordered or dropped');
});

test('AC-SEL-03-03 only AVAILABLE, unexpired options are routed; none gives NO_ELIGIBLE_OPTION', () => {
  const soon = new Date(NOW + 60_000).toISOString();
  const past = new Date(NOW - 1).toISOString();
  const mixed = compareQuotes(
    [
      result([option('OLD', 1000, sla(1, 1), past), option('LIVE', 40000, sla(2, 2), soon)]),
      result([option('DOWN', 500, sla(1, 1))], 'UNKNOWN_ERROR'),
    ],
    NOW
  ).options;
  assert.deepEqual(order(decideRoute(mixed, 'CHEAPEST', null)), ['LIVE']);
  const none = decideRoute([], 'FASTEST', null);
  assert.deepEqual(
    [none.source, none.selected, none.fallback, none.reason_code],
    ['NONE', null, [], 'NO_ELIGIBLE_OPTION']
  );
});

test('AC-SEL-03-04 an override of an eligible option wins; the policy order stays as fallback', () => {
  const std = options.find((o) => o.service_code === 'STD')!;
  const d = decideRoute(options, 'CHEAPEST', {
    carrier_account_id: std.carrier_account_id.toUpperCase(),
    service_code: 'STD',
  });
  assert.equal(d.source, 'OVERRIDE');
  assert.equal(d.selected, std);
  assert.deepEqual(order(d), ['STD', 'NOSLA', 'ECO', 'EXP']);
  assert.deepEqual([d.override?.status, d.override?.reason_code], ['APPLIED', null]);
});

test('AC-SEL-03-05 an override naming no eligible option is REJECTED and the policy decides', () => {
  const eco = options.find((o) => o.service_code === 'ECO')!;
  for (const named of [
    { carrier_account_id: randomUUID(), service_code: 'ECO' },
    { carrier_account_id: eco.carrier_account_id, service_code: 'eco' },
  ]) {
    const d = decideRoute(options, 'FASTEST', named);
    assert.equal(d.source, 'POLICY');
    assert.deepEqual(order(d), ['EXP', 'STD', 'ECO', 'NOSLA']);
    assert.deepEqual(d.override, {
      ...named,
      status: 'REJECTED',
      reason_code: 'OPTION_NOT_ELIGIBLE',
    });
  }
  const empty = decideRoute([], 'CHEAPEST', {
    carrier_account_id: randomUUID(),
    service_code: 'A',
  });
  assert.deepEqual([empty.source, empty.override?.status], ['NONE', 'REJECTED']);
});

const body = {
  origin: { province_code: '79', district_code: '760', ward_code: '26734' },
  destination: { province_code: '01', district_code: '001', ward_code: '00001' },
  parcel: { weight_gram: 500, declared_value_vnd: 200000 },
  cod_amount_vnd: 150000,
  strategy: 'CHEAPEST',
};
const fieldOf = (payload: unknown) => {
  try {
    routingDecisionInput(payload);
  } catch (error) {
    assert.ok(error instanceof CanonicalApiException);
    assert.equal(error.code, 'VALIDATION_ERROR');
    assert.ok(!JSON.stringify(error.getResponse()).includes('SECRET'), 'no value is echoed');
    return error.fields?.map((f) => f.field);
  }
  return null;
};

test('AC-SEL-03-06 the body is the live-quote body plus a strategy and an optional override', () => {
  const id = randomUUID().toUpperCase();
  const ok = routingDecisionInput({
    ...body,
    override: { carrier_account_id: id, service_code: 'STD' },
  });
  assert.deepEqual(
    [ok.strategy, ok.override, ok.quote.cod_amount_vnd],
    ['CHEAPEST', { carrier_account_id: id.toLowerCase(), service_code: 'STD' }, 150000]
  );
  assert.equal(routingDecisionInput({ ...body, override: null }).override, null);
  const { strategy: _s, ...noStrategy } = body;
  // A2 (D9): an absent strategy defers to the shop's policy; null is still invalid.
  assert.equal(routingDecisionInput(noStrategy).strategy, null);
  assert.deepEqual(fieldOf({ ...body, strategy: null }), ['strategy']);
  assert.deepEqual(fieldOf({ ...body, strategy: 'SECRET' }), ['strategy']);
  assert.deepEqual(fieldOf({ ...body, strategy: ['CHEAPEST'] }), ['strategy']);
  assert.deepEqual(fieldOf({ ...body, override: 'SECRET' }), ['override']);
  assert.deepEqual(fieldOf({ ...body, override: { service_code: 'A', merchant_id: 'SECRET' } }), [
    'override',
  ]);
  assert.deepEqual(
    fieldOf({ ...body, override: { carrier_account_id: 'SECRET', service_code: 'A' } }),
    ['override.carrier_account_id']
  );
  assert.deepEqual(
    fieldOf({ ...body, override: { carrier_account_id: id, service_code: 'SE CRET' } }),
    ['override.service_code']
  );
  assert.deepEqual(fieldOf({ ...body, merchant_id: 'SECRET' }), ['body']);
  assert.deepEqual(fieldOf(JSON.parse('{"__proto__":{"x":1},"strategy":"CHEAPEST"}')), ['body']);
  assert.deepEqual(fieldOf({ ...body, cod_amount_vnd: -1 }), ['cod_amount_vnd']);
  assert.deepEqual(fieldOf([body]), ['body']);
});

test('AC-SEL-03-10 with no holder of the requested badge the policy never claims POLICY', () => {
  // SEL-01 gives an option without an SLA only the CHEAPEST badge.
  const untimed = compareQuotes(
    [result([option('ECO', 20000), option('SAVER', 15000)])],
    NOW
  ).options;
  for (const strategy of ['FASTEST', 'BALANCED'] as const) {
    const d = decideRoute(untimed, strategy, null);
    assert.equal(d.selected?.badges.includes(strategy), false, strategy);
    assert.deepEqual(
      [d.source, d.reason_code, order(d)],
      ['FALLBACK', 'NO_BADGE_HOLDER', ['SAVER', 'ECO']],
      strategy
    );
  }
  const cheapest = decideRoute(untimed, 'CHEAPEST', null);
  assert.deepEqual([cheapest.source, cheapest.reason_code], ['POLICY', null]);
  const rejected = decideRoute(untimed, 'FASTEST', {
    carrier_account_id: randomUUID(),
    service_code: 'ECO',
  });
  assert.deepEqual(
    [rejected.source, rejected.reason_code, rejected.override?.status],
    ['FALLBACK', 'NO_BADGE_HOLDER', 'REJECTED']
  );
  const eco = untimed.find((o) => o.service_code === 'ECO')!;
  const applied = decideRoute(untimed, 'FASTEST', {
    carrier_account_id: eco.carrier_account_id,
    service_code: 'ECO',
  });
  assert.deepEqual(
    [applied.source, applied.reason_code, order(applied)],
    ['OVERRIDE', null, ['ECO', 'SAVER']]
  );
});
