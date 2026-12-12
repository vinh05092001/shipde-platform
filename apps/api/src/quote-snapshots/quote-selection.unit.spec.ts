import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AdapterUnavailableError } from '../quotes/carrier-quote-client';
import { rewriteSelectionPath } from './quote-selection-http';
import { quoteSelectionInput } from './quote-selection-input';
import { body, failure, harness, ids, quoted } from './quote-selection.unit-support';

test('AC-QTE-03-08 refuses a malformed selection naming the field only', async () => {
  const cases: Array<[Record<string, unknown>, unknown, string]> = [
    [body({ extra: 1 }), 'k-1', 'body'],
    [body({ service_codes: ['GHN_STANDARD'] }), 'k-1', 'service_codes'],
    [body({ account_ids: [ids.account] }), 'k-1', 'account_ids'],
    [body({ carrier_account_id: 'call 0912345678' }), 'k-1', 'carrier_account_id'],
    [body({ carrier_account_id: undefined }), 'k-1', 'carrier_account_id'],
    [body({ service_code: 'GHN STANDARD' }), 'k-1', 'service_code'],
    [body({ total_fee_vnd: undefined }), 'k-1', 'total_fee_vnd'],
    [body({ total_fee_vnd: -1 }), 'k-1', 'total_fee_vnd'],
    [body({ total_fee_vnd: 70400.5 }), 'k-1', 'total_fee_vnd'],
    [body({ total_fee_vnd: '70400' }), 'k-1', 'total_fee_vnd'],
    [body({ parcel: { weight_gram: 0, declared_value_vnd: 1 } }), 'k-1', 'parcel.weight_gram'],
    [body(), undefined, 'Idempotency-Key'],
    [body(), 'x'.repeat(129), 'Idempotency-Key'],
    [body(), 'a b', 'Idempotency-Key'],
  ];
  for (const [b, key, field] of cases) {
    const error = await failure(Promise.resolve().then(() => quoteSelectionInput(b, key)));
    assert.deepEqual([error.status, error.code, error.fields], [400, 'VALIDATION_ERROR', [field]]);
    assert.ok(!JSON.stringify(error).includes('0912345678'));
  }
  const ok = quoteSelectionInput(body({ carrier_account_id: ids.account.toUpperCase() }), 'k-1');
  assert.equal(ok.carrier_account_id, ids.account);
  assert.deepEqual(ok.request.service_codes, ['GHN_STANDARD']);
  assert.deepEqual(ok.request.account_ids, [ids.account]);
  // D17: an undecodable id on either route becomes a fixed unknown id; a decodable one is kept.
  assert.equal(
    rewriteSelectionPath('/api/v1/orders/%FF/quote-snapshots'),
    '/api/v1/orders/invalid/quote-snapshots'
  );
  assert.equal(
    rewriteSelectionPath('/api/v1/quote-snapshots/%E0%A4?x=1'),
    '/api/v1/quote-snapshots/invalid?x=1'
  );
  assert.equal(
    rewriteSelectionPath(`/api/v1/quote-snapshots/${ids.order}`),
    `/api/v1/quote-snapshots/${ids.order}`
  );
});

test('AC-QTE-03-09 records the carrier exchange once, replays without asking, conflicts on reuse', async () => {
  const h = harness(async () => quoted());
  const first = await h.select();
  assert.equal(first.replayed, false);
  assert.equal(first.snapshot.order_id, ids.order);
  assert.equal(first.snapshot.total_payable_vnd, 70400);
  assert.equal(first.snapshot.integrity, 'VERIFIED');
  assert.equal(first.snapshot.captured_by, ids.actor);
  assert.deepEqual(
    h.calls.map((c) => [c.account, c.service]),
    [[ids.account, 'GHN_STANDARD']]
  );
  const again = await h.select();
  assert.deepEqual([again.replayed, again.snapshot.id], [true, first.snapshot.id]);
  assert.equal(h.calls.length, 1, 'a replay never asks the carrier');
  const other = await failure(h.select('pick-0001', body({ service_code: 'GHN_FAST' })));
  assert.deepEqual([other.status, other.code], [409, 'IDEMPOTENCY_CONFLICT']);
  const changedTotal = await failure(h.select('pick-0001', body({ total_fee_vnd: 70401 })));
  assert.deepEqual([changedTotal.status, changedTotal.code], [409, 'IDEMPOTENCY_CONFLICT']);
  assert.equal(h.calls.length, 1);
  assert.equal(h.rows.length, 1);
});

test('AC-QTE-03-09 a capture-key race reported by the store answers from the winner', async () => {
  const winner = harness(async () => quoted());
  const won = await winner.select('race-1');
  // The second request read no row under the key, then lost the insert to the first.
  const h = harness(async () => quoted({}, { received_at_ms: Date.now() - 2000 }));
  let reads = 0;
  const store = (h.service as unknown as { snapshots: { findByCaptureKey: unknown } }).snapshots;
  const original = store.findByCaptureKey as (m: string, k: string) => Promise<unknown>;
  store.findByCaptureKey = async (m: string, k: string) => {
    reads += 1;
    if (reads === 1) return null;
    h.rows.push(...winner.rows);
    return original.call(store, m, k);
  };
  h.rows.push(...winner.rows);
  const result = await h.select('race-1');
  assert.deepEqual([result.replayed, result.snapshot.id], [true, won.snapshot.id]);
});

test('AC-QTE-03-10 maps every carrier outcome truthfully and records nothing on failure', async () => {
  const expect = async (
    answer: (signal: AbortSignal) => Promise<never | ReturnType<typeof quoted>>,
    status: number,
    code: string,
    fields?: string[]
  ) => {
    const h = harness(answer as never);
    const error = await failure(h.select());
    assert.deepEqual([error.status, error.code], [status, code], code);
    if (fields) assert.deepEqual(error.fields, fields);
    assert.equal(h.rows.length, 0);
    return error;
  };
  await expect(() => Promise.reject(new AdapterUnavailableError()), 503, 'CARRIER_UNAVAILABLE');
  await expect(() => Promise.reject(new Error('socket hang up')), 503, 'CARRIER_UNAVAILABLE');
  let aborted = false;
  const hang = (signal: AbortSignal) => {
    signal.addEventListener('abort', () => (aborted = true));
    return new Promise<never>(() => undefined);
  };
  const timeout = await expect(hang, 503, 'CARRIER_UNAVAILABLE');
  assert.equal(timeout.retryable, true);
  assert.equal(aborted, true, 'the adapter is told to stop at the ceiling');
  await expect(
    async () => ({ kind: 'UNSUPPORTED', reason_code: 'NO_MATCHING_SERVICE' }) as never,
    422,
    'QUOTE_UNAVAILABLE',
    ['service_code']
  );
  await expect(
    async () => ({ kind: 'ACCOUNT_ACTION_REQUIRED', reason_code: 'TOKEN' }) as never,
    422,
    'QUOTE_UNAVAILABLE',
    ['carrier_account_id']
  );
  await expect(async () => quoted({ service_code: 'GHN_FAST' }), 502, 'CARRIER_RESPONSE_INVALID', [
    'option.service_code',
  ]);
  const leaked = await expect(
    async () => quoted({}, { response_body: '{"auth":"Bearer eyJhbGciOi"}' }),
    502,
    'CARRIER_RESPONSE_INVALID',
    ['exchange.response_body']
  );
  assert.ok(!JSON.stringify(leaked).includes('eyJhbGciOi'));
  const now = Date.now();
  const expired = await expect(
    async () =>
      quoted(
        { expires_at: new Date(now - 60_000).toISOString() },
        { received_at_ms: now - 120_000 }
      ),
    409,
    'QUOTE_EXPIRED'
  );
  assert.equal(expired.retryable, true);
});
