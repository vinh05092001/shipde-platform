import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { ArgumentsHost } from '@nestjs/common';
import { CanonicalApiException } from '../auth/auth.service';
import {
  AdapterUnavailableError,
  type CarrierQuoteClient,
  type CarrierQuoteOutcome,
  type QuoteAccount,
} from './carrier-quote-client';
import { fanOutQuotes, type AccountQuoteResult } from './quote-fanout';
import { liveQuoteInput } from './quote-input';
import type { QuoteAddress } from './quote-address';
import { QuotesErrorFilter } from './quotes-error.filter';

/** FEAT-ADR-02 D10: these specs exercise the fan-out with every carrier's address resolved. */
const ids = { mapping_version: 'synthetic', province: 'P', district: 'D', ward: 'W' };
const everyCarrierMapped = {
  get: () => ({ ids: { origin: ids, destination: ids } }),
} as unknown as ReadonlyMap<string, QuoteAddress>;

const address = { province_code: '79', district_code: '760', ward_code: '26734' };
const body = {
  origin: address,
  destination: { province_code: '01', district_code: '001', ward_code: '00001' },
  parcel: { weight_gram: 500, declared_value_vnd: 200000 },
  cod_amount_vnd: 150000,
};
const request = liveQuoteInput(body);
const account = (carrier_code: QuoteAccount['carrier_code'] = 'GHN'): QuoteAccount => ({
  id: randomUUID(),
  merchant_id: 'm',
  carrier_code,
  environment: 'sandbox',
});
const quoted = (fee = 32000): CarrierQuoteOutcome => ({
  kind: 'QUOTED',
  options: [{ service_code: 'STANDARD', total_fee_vnd: fee, expires_at: null }],
});
const never = () => new Promise<CarrierQuoteOutcome>(() => undefined);
const after = (ms: number, value: CarrierQuoteOutcome) =>
  new Promise<CarrierQuoteOutcome>((resolve) => setTimeout(() => resolve(value), ms));

/** A stub client keyed by account; it records when each call started and its signal. */
function stub(byAccount: Map<string, () => Promise<CarrierQuoteOutcome>>) {
  const calls: { id: string; at: number; signal: AbortSignal }[] = [];
  const client: CarrierQuoteClient = {
    quote: (a, _r, signal) => {
      calls.push({ id: a.id, at: Date.now(), signal });
      return byAccount.get(a.id)!();
    },
  };
  return { client, calls };
}

const byId = (results: AccountQuoteResult[], id: string) =>
  results.find((r) => r.carrier_account_id === id)!;

test('AC-QTE-01-01 a slow account times out alone while the others answer in parallel', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  const [fast, slow, down] = [account(), account('GHTK'), account('JT')];
  const { client, calls } = stub(
    new Map([
      [fast.id, () => after(100, quoted())],
      [slow.id, never], // ignores its abort signal entirely
      [down.id, () => new Promise((_, reject) => setTimeout(() => reject(new Error('reset')), 50))],
    ])
  );
  let done = false;
  const pending = fanOutQuotes(
    client,
    [fast, slow, down],
    request,
    { accountTimeoutMs: 1000, budgetMs: 8000 },
    0,
    everyCarrierMapped
  ).then((r) => ((done = true), r));
  await Promise.resolve();
  await Promise.resolve();
  assert.deepEqual(
    calls.map((c) => c.at),
    [0, 0, 0],
    'every account is asked at once'
  );
  const flush = () => new Promise((r) => setImmediate(r));
  t.mock.timers.tick(100);
  await flush();
  t.mock.timers.tick(899);
  await flush();
  assert.equal(done, false, 'still waiting only for the slow account');
  assert.equal(calls.find((c) => c.id === slow.id)!.signal.aborted, false);
  t.mock.timers.tick(1);
  const results = await pending;
  assert.equal(byId(results, fast.id).availability, 'AVAILABLE');
  assert.equal(byId(results, fast.id).latency_ms, 100);
  assert.deepEqual(byId(results, fast.id).options, [
    { service_code: 'STANDARD', total_fee_vnd: 32000, expires_at: null, sla_days: null },
  ]);
  assert.deepEqual(
    { ...byId(results, slow.id), carrier_account_id: '' },
    {
      carrier_account_id: '',
      carrier_code: 'GHTK',
      availability: 'UNKNOWN_ERROR',
      reason_code: 'TIMEOUT',
      latency_ms: 1000,
      options: [],
    }
  );
  assert.equal(
    calls.find((c) => c.id === slow.id)!.signal.aborted,
    true,
    'the slow call is aborted'
  );
  assert.equal(byId(results, down.id).reason_code, 'PROVIDER_ERROR');
  assert.notEqual(byId(results, down.id).availability, 'UNSUPPORTED');
});

test('AC-QTE-01-02 the overall budget caps every account timeout and an exhausted budget asks nobody', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10_000 });
  const slow = account();
  const { client, calls } = stub(new Map([[slow.id, never]]));
  const limits = { accountTimeoutMs: 6000, budgetMs: 8000 };
  // 7.5 s of the 8 s budget is already spent before the fan-out starts.
  const pending = fanOutQuotes(client, [slow], request, limits, 10_000 - 7500, everyCarrierMapped);
  t.mock.timers.tick(500);
  const [late] = await pending;
  assert.equal(late.reason_code, 'TIMEOUT');
  assert.equal(late.latency_ms, 500);

  const spent = fanOutQuotes(
    client,
    [slow],
    request,
    limits,
    Date.now() - 9000,
    everyCarrierMapped
  );
  t.mock.timers.tick(0);
  const [none] = await spent;
  assert.equal(none.reason_code, 'TIMEOUT');
  assert.equal(calls.length, 1, 'no carrier is called once the budget is gone');
});

test('AC-QTE-01-03 carrier answers map to canonical availability without guessing', async () => {
  const cases: [CarrierQuoteOutcome | Error, string, string | null, string[] | null][] = [
    [quoted(), 'AVAILABLE', null, null],
    [
      { kind: 'UNSUPPORTED', reason_code: 'ROUTE_NOT_SERVED' },
      'UNSUPPORTED',
      'ROUTE_NOT_SERVED',
      null,
    ],
    [
      { kind: 'ACCOUNT_ACTION_REQUIRED', reason_code: 'TOKEN_EXPIRED' },
      'ACCOUNT_ACTION_REQUIRED',
      'TOKEN_EXPIRED',
      null,
    ],
    [new AdapterUnavailableError(), 'UNKNOWN_ERROR', 'ADAPTER_UNAVAILABLE', null],
    [quoted(1234.5), 'UNKNOWN_ERROR', 'INVALID_RESPONSE', null],
    [quoted(), 'UNSUPPORTED', 'NO_MATCHING_SERVICE', ['EXPRESS']],
  ];
  for (const [outcome, availability, reason, services] of cases) {
    const a = account();
    const client: CarrierQuoteClient = {
      quote: async () => {
        if (outcome instanceof Error) throw outcome;
        return outcome;
      },
    };
    const input = { ...request, service_codes: services };
    const [r] = await fanOutQuotes(
      client,
      [a],
      input,
      { accountTimeoutMs: 50, budgetMs: 80 },
      Date.now(),
      everyCarrierMapped
    );
    assert.deepEqual([r.availability, r.reason_code], [availability, reason]);
    if (availability !== 'AVAILABLE') assert.deepEqual(r.options, []);
  }
});

test('AC-QTE-01-04 invalid quote input is a 400 naming fields, never echoing values', () => {
  const bad: [unknown, string][] = [
    [{ ...body, cod_amount_vnd: 1000.5 }, 'cod_amount_vnd'],
    [{ ...body, parcel: { ...body.parcel, length_cm: 10 } }, 'parcel.length_cm'],
    [{ ...body, origin: { ...address, ward_code: '<script>' } }, 'origin.ward_code'],
    [{ ...body, origin: { ...address, district_code: undefined } }, 'origin.district_code'],
    [{ ...body, origin: { ...address, street_line: '  ' } }, 'origin.street_line'],
    [{ ...body, origin: { ...address, street_line: 'x'.repeat(513) } }, 'origin.street_line'],
    [{ ...body, merchant_id: randomUUID() }, 'body'],
    [{ ...body, account_ids: ['not-a-uuid'] }, 'account_ids'],
  ];
  for (const [input, field] of bad) {
    assert.throws(
      () => liveQuoteInput(input),
      (err: unknown) => {
        assert.ok(err instanceof CanonicalApiException);
        assert.equal(err.getStatus(), 400);
        const text = JSON.stringify(err.getResponse());
        assert.match(text, /VALIDATION_ERROR/);
        assert.ok(text.includes(`"field":"${field}"`), text);
        assert.ok(!text.includes('<script>') && !text.includes('1000.5'));
        return true;
      }
    );
  }
});

test('AC-QTE-01-05 an unexpected failure is a 500 INTERNAL_ERROR with correlation and no detail', () => {
  const sent: { status?: number; body?: unknown; headers: Record<string, string> } = {
    headers: {},
  };
  const res = {
    setHeader: (k: string, v: string) => (sent.headers[k] = v),
    status: (s: number) => ((sent.status = s), res),
    json: (b: unknown) => ((sent.body = b), res),
  };
  const host = {
    switchToHttp: () => ({
      getRequest: () => ({ correlationId: 'corr-1' }),
      getResponse: () => res,
    }),
  } as unknown as ArgumentsHost;
  const filter = new QuotesErrorFilter();
  (filter as unknown as { logger: { error: () => void } }).logger = { error: () => undefined };
  filter.catch(new Error('db password=secret at 10.0.0.1'), host);
  assert.equal(sent.status, 500);
  assert.deepEqual(sent.body, {
    error: { code: 'INTERNAL_ERROR', message: 'Không thể báo giá lúc này', retryable: true },
    meta: { correlation_id: 'corr-1' },
  });
});
