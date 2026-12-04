import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import {
  promotionInput,
  readPromotionBody,
  registerPromotionBodyParser,
  rewritePromotionPath,
  storedPromotion,
} from './statement-promotion-http';
import { groupLines, planBatches } from './statement-promotion-plan';

const ID = '33333333-3333-4333-8333-333333333333';
const PERIOD = '55555555-5555-4555-8555-555555555555';

function fieldError(fn: () => unknown, status: number, field: string) {
  assert.throws(fn, (e: unknown) => {
    assert.ok(e instanceof CanonicalApiException);
    assert.equal(e.getStatus(), status);
    const r = e.getResponse() as { error: { fields: { field: string }[] } };
    assert.equal(r.error.fields[0].field, field);
    return true;
  });
}

test('AC-IMP-04-17 the body is exactly {period_id} with a UUID; values are never echoed', () => {
  assert.deepEqual(promotionInput({ period_id: PERIOD.toUpperCase() }), { period_id: PERIOD });
  fieldError(() => promotionInput([]), 400, 'body');
  fieldError(() => promotionInput({ period_id: PERIOD, merchant_id: ID }), 400, 'body');
  fieldError(() => promotionInput({ period_id: 'p-1' }), 400, 'period_id');
  fieldError(() => promotionInput({}), 400, 'period_id');
});

function request(body: string, headers: Record<string, string>) {
  const req = Readable.from([Buffer.from(body)]) as any;
  Object.assign(req, {
    method: 'POST',
    url: `/api/v1/carrier-statements/imports/${ID}/promotion`,
    headers,
  });
  return req;
}
function parse(req: any) {
  let handler: any;
  registerPromotionBodyParser({ use: (fn: unknown) => (handler = fn) });
  handler(req, {}, () => undefined);
  return readPromotionBody(req);
}

test('AC-IMP-04-17 the set-aside body: strict JSON 400, oversized 413, valid read after guards', async () => {
  const json = { 'content-type': 'application/json' };
  const ok = await parse(request(`{"period_id":"${PERIOD}"}`, { ...json, 'content-length': '50' }));
  assert.deepEqual(ok, { period_id: PERIOD });
  for (const bad of ['{"period_id":1,"period_id":2}', '{', '{"period_id":1.0}']) {
    const read = parse(request(bad, json)).then(promotionInput);
    await assert.rejects(read, (e: any) => e.getStatus() === 400);
  }
  await assert.rejects(
    parse(request('{}', { 'content-type': 'text/plain' })),
    (e: any) => e.getStatus() === 400
  );
  const big = request('{}', { ...json, 'content-length': '5000' });
  await assert.rejects(parse(big), (e: any) => e.getStatus() === 413);
});

test('AC-IMP-04-17 an undecodable import id is rewritten to a fixed unknown id (404 later)', () => {
  assert.equal(
    rewritePromotionPath('/api/v1/carrier-statements/imports/%FF/promotion?x=1'),
    '/api/v1/carrier-statements/imports/invalid/promotion?x=1'
  );
  const ok = `/api/v1/carrier-statements/imports/${ID}/promotion`;
  assert.equal(rewritePromotionPath(ok), ok);
  assert.equal(
    rewritePromotionPath('/api/v1/carrier-statements/imports/%FF/lines'),
    '/api/v1/carrier-statements/imports/%FF/lines'
  );
});

const result = {
  import_id: ID,
  revision: 2,
  period_id: PERIOD,
  raw_source_file_id: null,
  promoted_by: ID,
  promoted_at: '2026-12-04T09:00:00.000Z',
  batches: [
    {
      settlement_batch_id: ID,
      external_batch_ref: 'B1',
      line_count: 2,
      carrier_reported_amount_vnd: 560000,
      outcome: 'SUPERSEDED',
      superseded_import_id: PERIOD,
    },
  ],
};

test('AC-IMP-04-14 the stored result is checked field by field and fails closed', () => {
  assert.deepEqual(storedPromotion(result), result);
  const b = result.batches[0];
  for (const bad of [
    { ...result, extra: 1 },
    { ...result, batches: [] },
    { ...result, promoted_at: '2026-12-04' },
    { ...result, batches: [{ ...b, outcome: 'DELETED' }] },
    { ...result, batches: [{ ...b, carrier_reported_amount_vnd: -1 }] },
    { ...result, batches: [{ ...b, outcome: 'CREATED' }] },
    { ...result, batches: [{ ...b, superseded_import_id: null }] },
  ]) {
    assert.throws(
      () => storedPromotion(bad),
      (e: any) => e.getStatus() === 500
    );
  }
});

test('AC-IMP-04-15 planning is all or nothing and keeps first-row batch order', () => {
  const l = (row: number, ref: string, cod: bigint, fee: bigint) => ({
    row_number: row,
    status: 'VALID',
    waybill: `W${row}`,
    batch_ref: ref,
    cod_vnd: cod,
    fee_total_vnd: fee,
  });
  const groups = groupLines([l(1, 'B2', 5n, 1n), l(2, 'B1', 3n, 3n), l(3, 'B2', 0n, 2n)]);
  assert.deepEqual(
    groups.map((g) => [g.batch_ref, g.net_vnd, g.lines.length]),
    [
      ['B2', 2n, 2],
      ['B1', 0n, 1],
    ]
  );
  assert.throws(
    () => groupLines([]),
    (e: any) => e.getStatus() === 500
  );
  const held = {
    id: ID,
    external_batch_ref: 'B1',
    period_id: PERIOD,
    source_import_id: ID,
    source_revision: 2,
    bank_received_amount_vnd: null,
  };
  assert.throws(
    () => planBatches(groups, [held], 2, PERIOD),
    (e: any) => e.getResponse().error.code === 'REVISION_SUPERSEDED'
  );
  assert.deepEqual(
    planBatches(groups, [held], 3, PERIOD).map((p) => p.held?.id ?? null),
    [null, ID]
  );
});
