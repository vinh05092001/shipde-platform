import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  decodeAccountPeriodsResponse,
  decodePromotionResponse,
  summarizeStatementNetVnd,
} from '@/features/carrier-statements/promotion-decode';

// FEAT-IMP-04 Slice B3: strict closed decoders for period list (same account) and A3 promotion answer.
const ACCOUNT = '11111111-1111-4111-8111-111111111111';
const OTHER_ACCOUNT = '99999999-9999-4999-8999-999999999999';
const IMPORT_ID = '22222222-2222-4222-8222-222222222222';
const OTHER_IMPORT = '88888888-8888-4888-8888-888888888888';
const PERIOD_ID = '33333333-3333-4333-8333-333333333333';
const OTHER_PERIOD = '77777777-7777-4777-8777-777777777777';
const BATCH_ID = '44444444-4444-4444-8444-444444444444';
const ACTOR_ID = '55555555-5555-4555-8555-555555555555';
const RAW_FILE_ID = '66666666-6666-4666-8666-666666666666';

function periodFixture(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: PERIOD_ID,
    carrier_account_id: ACCOUNT,
    period_start: '2026-12-01',
    period_end: '2026-12-15',
    status: 'OPEN',
    closed_at: null,
    closed_by: null,
    created_by: ACTOR_ID,
    created_at: '2026-12-01T01:00:00.000Z',
    ...over,
  };
}

function promotionFixture(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    import_id: IMPORT_ID,
    revision: 2,
    period_id: PERIOD_ID,
    raw_source_file_id: RAW_FILE_ID,
    promoted_by: ACTOR_ID,
    promoted_at: '2026-12-06T04:00:00.000Z',
    batches: [
      {
        settlement_batch_id: BATCH_ID,
        external_batch_ref: 'LOT-01',
        line_count: 3,
        carrier_reported_amount_vnd: 455_000,
        outcome: 'CREATED',
        superseded_import_id: null,
      },
    ],
    ...over,
  };
}

test('AC-IMP-04-26: decodeAccountPeriodsResponse accepts exact same-account periods and rejects foreign account or bad shape', () => {
  const closedPeriod = periodFixture({
    id: OTHER_PERIOD,
    period_start: '2026-11-01',
    period_end: '2026-11-30',
    status: 'CLOSED',
    closed_at: '2026-12-01T02:00:00.000Z',
    closed_by: ACTOR_ID,
  });
  const ok = decodeAccountPeriodsResponse(
    {
      data: [periodFixture(), closedPeriod],
      meta: { correlation_id: 'corr-p1', page: 1, page_size: 200 },
    },
    { carrierAccountId: ACCOUNT, page: 1, pageSize: 200 }
  );
  assert.ok(ok !== null);
  assert.equal(ok.length, 2);
  assert.equal(ok[0].status, 'OPEN');
  assert.equal(ok[1].status, 'CLOSED');

  const badBodies: unknown[] = [
    null,
    { data: [], meta: { correlation_id: 'corr-p1', page: 2, page_size: 200 } },
    { data: [], meta: { correlation_id: 'corr-p1', page: 1, page_size: 50 } },
    { data: [], meta: { correlation_id: 'corr-p1', page: 1, page_size: 200, extra: true } },
    {
      data: [periodFixture({ carrier_account_id: OTHER_ACCOUNT })],
      meta: { correlation_id: 'corr-p1', page: 1, page_size: 200 },
    },
    {
      data: [periodFixture({ status: 'OPEN', closed_at: '2026-12-01T02:00:00.000Z' })],
      meta: { correlation_id: 'corr-p1', page: 1, page_size: 200 },
    },
    {
      data: [periodFixture({ status: 'CLOSED', closed_at: null, closed_by: null })],
      meta: { correlation_id: 'corr-p1', page: 1, page_size: 200 },
    },
    {
      data: [periodFixture({ period_start: '2026-02-30' })],
      meta: { correlation_id: 'corr-p1', page: 1, page_size: 200 },
    },
    {
      data: [periodFixture({ period_start: '2026-12-20', period_end: '2026-12-10' })],
      meta: { correlation_id: 'corr-p1', page: 1, page_size: 200 },
    },
  ];
  for (const body of badBodies) {
    assert.equal(
      decodeAccountPeriodsResponse(body, { carrierAccountId: ACCOUNT, page: 1, pageSize: 200 }),
      null,
      JSON.stringify(body)
    );
  }
});

test('AC-IMP-04-27/28: decodePromotionResponse verifies closed schema and exact import_id, revision, period_id identity', () => {
  const expected = { importId: IMPORT_ID, revision: 2, periodId: PERIOD_ID };
  const valid = decodePromotionResponse(
    { data: promotionFixture(), meta: { correlation_id: 'corr-ok' } },
    expected
  );
  assert.ok(valid !== null && valid.kind === 'ok');
  assert.equal(valid.data.import_id, IMPORT_ID);
  assert.equal(valid.data.batches[0].outcome, 'CREATED');

  const superseded = decodePromotionResponse(
    {
      data: promotionFixture({
        raw_source_file_id: null,
        batches: [
          {
            settlement_batch_id: BATCH_ID,
            external_batch_ref: 'LOT-01',
            line_count: 3,
            carrier_reported_amount_vnd: 0,
            outcome: 'SUPERSEDED',
            superseded_import_id: OTHER_IMPORT,
          },
        ],
      }),
      meta: { correlation_id: 'corr-sup' },
    },
    expected
  );
  assert.ok(superseded !== null && superseded.kind === 'ok');
  assert.equal(superseded.data.batches[0].outcome, 'SUPERSEDED');
  assert.equal(superseded.data.raw_source_file_id, null);

  // Wrong response identity -> explicitly classified as identity-mismatch
  const identityCases: Record<string, unknown>[] = [
    { import_id: OTHER_IMPORT },
    { revision: 3 },
    { period_id: OTHER_PERIOD },
  ];
  for (const over of identityCases) {
    const res = decodePromotionResponse(
      { data: promotionFixture(over), meta: { correlation_id: 'corr-id' } },
      expected
    );
    assert.equal(res.kind, 'identity-mismatch', JSON.stringify(over));
  }

  // Malformed or invariant-breaking payloads -> off-contract
  const batch = (promotionFixture().batches as Record<string, unknown>[])[0];
  const offContractCases: Record<string, unknown>[] = [
    { extra: 1 },
    { revision: 0 },
    { batches: [] },
    { promoted_at: '2026-02-30T00:00:00.000Z' },
    { promoted_by: 'not-a-uuid' },
    { raw_source_file_id: 'not-a-uuid' },
    { batches: [{ ...batch, outcome: 'CREATED', superseded_import_id: OTHER_IMPORT }] },
    { batches: [{ ...batch, outcome: 'SUPERSEDED', superseded_import_id: null }] },
    { batches: [{ ...batch, carrier_reported_amount_vnd: -1 }] },
    { batches: [{ ...batch, carrier_reported_amount_vnd: 12.5 }] },
    { batches: [{ ...batch, carrier_reported_amount_vnd: 2 ** 53 }] },
    { batches: [{ ...batch, line_count: 0 }] },
    { batches: [{ ...batch, external_batch_ref: '' }] },
    { batches: [{ ...batch, extra: true }] },
  ];
  for (const over of offContractCases) {
    const res = decodePromotionResponse(
      { data: promotionFixture(over), meta: { correlation_id: 'corr-bad' } },
      expected
    );
    assert.equal(res.kind, 'off-contract', JSON.stringify(over));
  }
  assert.equal(
    decodePromotionResponse({ data: promotionFixture(), meta: {}, extra: 1 }, expected).kind,
    'off-contract'
  );
});

test('AC-IMP-04-26: summarizeStatementNetVnd computes exact BigInt integer VND net and detects negative batch net', () => {
  const positive = summarizeStatementNetVnd([
    { batch_ref: 'B1', cod_total_vnd: 500_000, fee_total_vnd: 45_000 },
    { batch_ref: 'B2', cod_total_vnd: 1_200_000, fee_total_vnd: 100_000 },
  ]);
  assert.equal(positive.totalCodVnd, 1_700_000n);
  assert.equal(positive.totalFeeVnd, 145_000n);
  assert.equal(positive.totalNetVnd, 1_555_000n);
  assert.deepEqual(positive.negativeBatchRefs, []);

  const negative = summarizeStatementNetVnd([
    { batch_ref: 'B1', cod_total_vnd: 500_000, fee_total_vnd: 45_000 },
    { batch_ref: 'B-NEG', cod_total_vnd: 10_000, fee_total_vnd: 35_000 },
  ]);
  assert.deepEqual(negative.negativeBatchRefs, ['B-NEG']);
});
