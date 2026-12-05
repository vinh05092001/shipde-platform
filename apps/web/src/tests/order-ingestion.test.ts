import * as assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import {
  decodeIngestion,
  fieldIssues,
  IngestError,
  ingestFailureOf,
  parseBatch,
  postIngestion,
} from '@/features/order-ingestion/ingestion-api';

// FEAT-SRC-02 Slice B (AC-SRC-02-09): batch parsing, strict result decoding and failure states (D21–D23).
const BATCH = '00000000-0000-4000-8000-0000000000b1';
const ORDER = '00000000-0000-4000-8000-0000000000c1';
const created = {
  row_no: 1,
  external_order_id: 'PC-1',
  outcome: 'CREATED',
  order_id: ORDER,
  error: null,
};
const rejected = {
  row_no: 2,
  external_order_id: null,
  outcome: 'REJECTED',
  order_id: null,
  error: {
    code: 'VALIDATION_ERROR',
    status: 400,
    message: 'raw server text 0912345678',
    fields: [{ field: 'orders[1].order.expected_cod_vnd', code: 'INVALID', message: 'x' }],
  },
};
const result = (extra: object = {}, rows: object[] = [created, rejected]) => ({
  batch_id: BATCH,
  source_system: 'PANCAKE',
  created: 1,
  replayed: 0,
  rejected: 1,
  rows,
  ...extra,
});
const envelope = (data: object = result(), meta: object = { correlation_id: 'corr-1' }) => ({
  data,
  meta,
});
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

test('batch text: an array or an object with orders, 1-100 object rows; anything else is not sent', () => {
  assert.deepEqual(parseBatch('[{"external_order_id":"A"}]'), {
    rows: [{ external_order_id: 'A' }],
  });
  assert.equal('rows' in parseBatch('{"orders":[{"a":1}],"source_system":"SAPO"}'), true);
  assert.deepEqual(parseBatch('{orders'), { problem: 'not_json' });
  assert.deepEqual(parseBatch('[]'), { problem: 'no_rows' });
  assert.deepEqual(parseBatch('{"rows":[{}]}'), { problem: 'no_rows' });
  assert.deepEqual(parseBatch(JSON.stringify(Array.from({ length: 101 }, () => ({})))), {
    problem: 'too_many',
  });
  assert.deepEqual(parseBatch('[{}, "PC-2"]'), { problem: 'bad_row' });
  assert.deepEqual(parseBatch('[{}, null]'), { problem: 'bad_row' });
});

test('a contract answer decodes with every row, counts and no server message', () => {
  const decoded = decodeIngestion(envelope(), 'PANCAKE', 2);
  assert.equal(decoded?.correlationId, 'corr-1');
  assert.equal(decoded?.result.rows[0].order_id, ORDER);
  assert.deepEqual(decoded?.result.rows[1].error, {
    code: 'VALIDATION_ERROR',
    status: 400,
    fields: [{ field: 'orders[1].order.expected_cod_vnd', code: 'INVALID' }],
  });
  assert.equal(JSON.stringify(decoded).includes('0912345678'), false);
});

test('off-contract answers decode to null', () => {
  const bad: [string, unknown, number?][] = [
    ['a row missing', envelope(result({}, [created])), 2],
    ['rows out of order', envelope(result({}, [rejected, created]))],
    ['wrong count', envelope(result({ created: 2 }))],
    ['another source', envelope(result({ source_system: 'SAPO' }))],
    ['batch id not a uuid', envelope(result({ batch_id: 'b1' }))],
    [
      'order id on a rejected row',
      envelope(result({}, [created, { ...rejected, order_id: ORDER }])),
    ],
    ['created row without order', envelope(result({}, [{ ...created, order_id: null }, rejected]))],
    [
      'created row with an error',
      envelope(result({}, [{ ...created, error: rejected.error }, rejected])),
    ],
    ['unknown outcome', envelope(result({}, [{ ...created, outcome: 'UPDATED' }, rejected]))],
    ['extra data key', envelope(result({ raw: [] }))],
    ['extra row key', envelope(result({}, [{ ...created, phone: '0912' }, rejected]))],
    ['extra meta key', envelope(result(), { correlation_id: 'c', page: 1 })],
    ['unsafe correlation', envelope(result(), { correlation_id: 'a b' })],
    [
      'row status 500',
      envelope(result({}, [created, { ...rejected, error: { ...rejected.error, status: 500 } }])),
    ],
  ];
  for (const [name, body, rows] of bad)
    assert.equal(decodeIngestion(body, 'PANCAKE', rows ?? 2), null, name);
});

test('field issues keep a safe path and code only', () => {
  assert.deepEqual(
    fieldIssues([
      { field: 'orders[0].order.recipient.phone', code: 'INVALID', message: '0912345678' },
      { field: 'Nguyễn Văn A', code: 'INVALID', message: '' },
      { field: 'body', code: 'not upper case 0912', message: '' },
    ]),
    [
      { field: 'orders[0].order.recipient.phone', code: 'INVALID' },
      { field: 'body', code: 'INVALID' },
    ]
  );
  assert.equal(fieldIssues('x'), null);
});

test('each error status maps to its own state; 409 only by INGESTION_CONFLICT', () => {
  const err = (code: string) => ({ error: { code, message: 'm', retryable: true } });
  assert.equal(ingestFailureOf(401, null), 'expired');
  assert.equal(ingestFailureOf(403, err('FORBIDDEN')), 'forbidden');
  assert.equal(ingestFailureOf(400, err('VALIDATION_ERROR')), 'invalid');
  assert.equal(ingestFailureOf(413, null), 'too_large');
  assert.equal(ingestFailureOf(409, err('INGESTION_CONFLICT')), 'ingestion_conflict');
  assert.equal(ingestFailureOf(409, err('SOMETHING_ELSE')), 'unavailable');
  for (const status of [0, 415, 500, 503])
    assert.equal(ingestFailureOf(status, null), 'unavailable');
});

test('postIngestion sends the source and rows with the session; a 400 keeps its fields; 401 signs out', async () => {
  const sent: { url: string; init: RequestInit }[] = [];
  let answer: Response = new Response(JSON.stringify(envelope()), { status: 200 });
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    sent.push({ url, init });
    return answer;
  }) as typeof fetch;
  const rows = [{ external_order_id: 'PC-1' }, { external_order_id: 'x' }];
  const ok = await postIngestion(
    'tok',
    'PANCAKE',
    rows,
    () => assert.fail(),
    new AbortController().signal
  );
  assert.equal(ok.result.created, 1);
  assert.match(sent[0].url, /\/api\/v1\/orders\/ingestions$/);
  assert.equal((sent[0].init.headers as Record<string, string>).Authorization, 'Bearer tok');
  assert.deepEqual(JSON.parse(String(sent[0].init.body)), {
    source_system: 'PANCAKE',
    orders: rows,
  });

  answer = new Response(
    JSON.stringify({
      error: {
        code: 'VALIDATION_ERROR',
        message: 'm',
        retryable: false,
        fields: [{ field: 'orders', code: 'TOO_MANY', message: 'm' }],
      },
      meta: { correlation_id: 'corr-400' },
    }),
    { status: 400 }
  );
  const invalid = await postIngestion(
    'tok',
    'PANCAKE',
    rows,
    () => {},
    new AbortController().signal
  ).catch((e) => e);
  assert.ok(invalid instanceof IngestError);
  assert.equal(invalid.kind, 'invalid');
  assert.equal(invalid.correlationId, 'corr-400');
  assert.deepEqual(invalid.fields, [{ field: 'orders', code: 'TOO_MANY' }]);

  let expired = 0;
  answer = new Response('', { status: 401, headers: { 'x-correlation-id': 'corr-401' } });
  const e401 = await postIngestion(
    'tok',
    'PANCAKE',
    rows,
    () => expired++,
    new AbortController().signal
  ).catch((e) => e);
  assert.equal(e401.kind, 'expired');
  assert.equal(e401.correlationId, 'corr-401');
  assert.equal(expired, 1);

  answer = new Response(JSON.stringify(envelope(result({ created: 0 }))), { status: 200 });
  const off = await postIngestion(
    'tok',
    'PANCAKE',
    rows,
    () => {},
    new AbortController().signal
  ).catch((e) => e);
  assert.equal(off.kind, 'unavailable');
  assert.equal(off.correlationId, 'corr-1');

  globalThis.fetch = (async () => {
    throw new TypeError('network');
  }) as unknown as typeof fetch;
  const down = await postIngestion(
    'tok',
    'PANCAKE',
    rows,
    () => {},
    new AbortController().signal
  ).catch((e) => e);
  assert.equal(down.kind, 'unavailable');
});
