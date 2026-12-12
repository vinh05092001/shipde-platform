import { decodeComparedOption } from '../features/quote-comparison/quote-response';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  readRoute,
  routeQuery,
  filterRows,
  handoffRank,
  mergeRetry,
  mapRows,
} from '../features/quote-comparison/route-model';
import type {
  QuoteComparisonData,
  ComparedQuoteOption,
} from '../features/quote-comparison/quote-comparison-api';

test('only administrative codes, warehouse and parcel survive the URL round trip', () => {
  const draft = readRoute('?warehouse_id=wh&destWard=00001&weightGram=500&phone=private');
  assert.deepEqual(readRoute(routeQuery(draft)), draft);
  assert.ok(!routeQuery(draft).includes('private'));
  assert.equal(readRoute('?weight_gram=750&cod_amount_vnd=900').weightGram, '750');
  assert.equal(readRoute(routeQuery({ ...draft, codVnd: '' })).codVnd, '');
  assert.notEqual(routeQuery({ ...draft, weightGram: '501' }), routeQuery(draft));
});

test('a handoff filter hides only explicit refusals and ranks confirmed rows first', () => {
  const yes = { status: 'CONFIRMED', source: 'GHN', reason: null },
    unknown = { ...yes, status: 'UNVERIFIED' },
    no = { ...yes, status: 'NOT_SUPPORTED' };
  const rows = [
    { handoff: { pickup: yes, dropoff: unknown, delivery: yes } },
    { handoff: { pickup: unknown, dropoff: yes, delivery: yes } },
    { handoff: { pickup: no, dropoff: no, delivery: yes } },
    {},
  ] as ComparedQuoteOption[];
  assert.deepEqual(filterRows(rows, 'ALL'), rows);
  assert.deepEqual(filterRows(rows, 'DROPOFF'), [rows[0], rows[1], rows[3]]);
  assert.deepEqual(filterRows(rows, 'PICKUP'), [rows[0], rows[1], rows[3]]);
  assert.deepEqual(
    rows.map((r) => handoffRank(r, 'DROPOFF')),
    [1, 0, 2, 1]
  );
});

test('retry replaces only the requested account and drops badges ranked against one account', () => {
  const old = {
    results: [{ carrier_account_id: 'a' }, { carrier_account_id: 'b' }],
    options: [{ carrier_account_id: 'a', badges: ['CHEAPEST'] }],
  } as QuoteComparisonData;
  const retry = {
    results: [{ carrier_account_id: 'b' }],
    options: [{ carrier_account_id: 'b', badges: ['CHEAPEST'] }],
  } as QuoteComparisonData;
  const merged = mergeRetry(old, retry, 'b');
  assert.deepEqual(merged.results, [old.results[0], retry.results[0]]);
  assert.deepEqual(
    merged.options.map((o) => [o.carrier_account_id, o.badges]),
    [
      ['a', []],
      ['b', []],
    ]
  );
});

test('legacy quotes without a receipt keep evidence unknown; scoped report facts stay private below threshold', () => {
  const raw = {
    carrier_account_id: '11111111-1111-4111-8111-111111111111',
    carrier_code: 'GHN',
    service_code: 'ECO',
    total_fee_vnd: 100,
    expires_at: null,
    sla_days: null,
    balanced_score: null,
    badges: ['CHEAPEST'],
    historical_performance: null,
  };
  const quoted = decodeComparedOption(raw);
  assert.ok(quoted);
  const data = {
    results: [],
    options: [quoted],
    compared_at: '2026-12-11T10:00:00Z',
    truncated: false,
    history: { available: false, reason_code: 'PERFORMANCE_SOURCE_UNAVAILABLE' },
  } as const;
  const [row] = mapRows({ ...data, options: [quoted], results: [] });
  assert.equal(row.fetchedAt, undefined);
  const reliability = {
    metric: 'DELIVERY_SUCCESS_RATE',
    scope: 'SHOP_CARRIER',
    window_days: 30,
    delivered: 15,
    settled: 20,
    level: 'HIDDEN',
    rate: null,
  };
  assert.equal(decodeComparedOption({ ...raw, reliability })?.reliability?.rate, null);
  assert.equal(decodeComparedOption({ ...raw, reliability: { ...reliability, rate: 0.75 } }), null);
  assert.equal(
    decodeComparedOption({ ...raw, fees: [{ code: 'BASE_FREIGHT', amount_vnd: 0.5 }] }),
    null
  );
});
