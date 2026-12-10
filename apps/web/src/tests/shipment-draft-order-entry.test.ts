import * as assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { contractErrors } from '../../e2e/openapi-response';
import { draft, failure, ID } from '../../e2e/shipment-draft-fixtures';
import {
  createDraftForOrder,
  newOrderDraftKey,
  OrderDraftError,
} from '../features/shipment-drafts/order-draft-api';

// FEAT-SHP-01 Slice C (D14, AC-SHP-01-10): the order screen's create call decides every answer
// class from the status line and closed contract facts, and never trusts a draft for another order.
const ORDER_ID = '5d1c0a2e-0000-4000-8000-0000000000aa';
const OTHER = '9a8b7c6d-1111-4222-8333-444455556666';
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

type Sent = { url: string; init: RequestInit };
function answer(status: number, json: unknown, sent: Sent[] = []) {
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    sent.push({ url, init });
    return new Response(JSON.stringify(json), {
      status,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;
  return sent;
}
async function refused(): Promise<OrderDraftError> {
  try {
    await createDraftForOrder('tok', ORDER_ID, 'shp01-0123456789abcdef');
  } catch (error) {
    assert.ok(error instanceof OrderDraftError);
    return error;
  }
  assert.fail('expected a refusal');
}
const createdFor = (orderId: string) => {
  const ok = draft(1, { source_order_id: orderId });
  return { status: 201, json: ok.json };
};

test('a 201 for this order opens its draft; the request carries only the order and the key', async () => {
  const body = createdFor(ORDER_ID);
  assert.deepEqual(contractErrors('createShipmentDraft', 201, body.json), []);
  const sent = answer(201, body.json);
  const result = await createDraftForOrder('tok', ORDER_ID, 'shp01-0123456789abcdef');
  assert.deepEqual(result, { kind: 'created', draftId: ID });
  assert.equal(sent.length, 1);
  assert.match(sent[0].url, /\/api\/v1\/shipment-drafts$/);
  assert.equal(sent[0].init.method, 'POST');
  assert.deepEqual(JSON.parse(String(sent[0].init.body)), { source_order_id: ORDER_ID });
  const headers = sent[0].init.headers as Record<string, string>;
  assert.equal(headers['Idempotency-Key'], 'shp01-0123456789abcdef');
  assert.equal(headers.Authorization, 'Bearer tok');
});

test('a 201 that is not a closed draft of this order is an unknown outcome', async () => {
  answer(201, createdFor(OTHER).json);
  assert.equal((await refused()).kind, 'unavailable');
  answer(201, { data: { id: ID }, meta: { correlation_id: 'c1' } });
  const broken = await refused();
  assert.equal(broken.kind, 'unavailable');
  assert.equal(broken.correlationId, 'c1');
});

test('409 SHIPMENT_DRAFT_EXISTS with a draft id opens that draft; without one it is retried', async () => {
  const exists = failure(409, 'SHIPMENT_DRAFT_EXISTS', { draft_id: OTHER });
  assert.deepEqual(contractErrors('createShipmentDraft', 409, exists.json), []);
  answer(409, exists.json);
  assert.deepEqual(await createDraftForOrder('tok', ORDER_ID, 'shp01-0123456789abcdef'), {
    kind: 'existing',
    draftId: OTHER,
  });
  answer(409, failure(409, 'SHIPMENT_DRAFT_EXISTS').json);
  assert.equal((await refused()).kind, 'unavailable');
  answer(409, failure(409, 'IDEMPOTENCY_CONFLICT', { draft_id: OTHER }).json);
  assert.equal((await refused()).kind, 'unavailable');
});

test('settled refusals keep only known field names and the lookup code', async () => {
  answer(
    400,
    failure(400, 'VALIDATION_ERROR', {
      fields: [
        { field: 'weight_gram', code: 'INVALID', message: 'x' },
        { field: 'recipient.phone', code: 'INVALID', message: 'x' },
        { field: 'weight_gram', code: 'INVALID', message: 'x' },
      ],
    }).json
  );
  const rejected = await refused();
  assert.equal(rejected.kind, 'rejected');
  assert.deepEqual(rejected.fields, ['weight_gram']);
  assert.equal(rejected.correlationId, 'corr-400');
  for (const [status, kind] of [
    [401, 'unauthenticated'],
    [403, 'forbidden'],
    [404, 'not_found'],
    [500, 'unavailable'],
    [503, 'unavailable'],
  ] as const) {
    answer(status, failure(status, 'X').json);
    const error = await refused();
    assert.equal(error.kind, kind, String(status));
    assert.deepEqual(error.fields, []);
  }
});

test('a lost connection is an unknown outcome; keys are fresh and inside the 16–128 range', async () => {
  globalThis.fetch = (async () => {
    throw new TypeError('network');
  }) as typeof fetch;
  assert.equal((await refused()).kind, 'unavailable');
  const a = newOrderDraftKey();
  assert.match(a, /^shp01-[0-9a-f]{32}$/);
  assert.notEqual(a, newOrderDraftKey());
});
