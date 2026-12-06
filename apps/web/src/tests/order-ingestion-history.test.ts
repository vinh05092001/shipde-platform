import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  decodeBatchDetail,
  decodeBatchList,
  historyFailureOf,
} from '../features/order-ingestion/ingestion-history-api';

const BATCH_ID = '00000000-0000-4000-8000-0000000000b1';
const ACTOR_ID = '00000000-0000-4000-8000-0000000000a1';
const ORDER_1 = '00000000-0000-4000-8000-0000000000c1';
const ORDER_2 = '00000000-0000-4000-8000-0000000000c2';

const baseSummary = {
  batch_id: BATCH_ID,
  source_system: 'PANCAKE',
  channel: 'API',
  ingested_at: '2026-12-06T07:00:00.000Z',
  ingested_by: ACTOR_ID,
  row_count: 3,
  created: 1,
  replayed: 1,
  rejected: 1,
};

const baseRows = [
  { row_no: 1, external_order_id: 'EXT-1', outcome: 'CREATED', order_id: ORDER_1, error: null },
  { row_no: 2, external_order_id: 'EXT-2', outcome: 'REPLAYED', order_id: ORDER_2, error: null },
  {
    row_no: 3,
    external_order_id: 'EXT-3',
    outcome: 'REJECTED',
    order_id: null,
    error: {
      code: 'VALIDATION_ERROR',
      status: 400,
      fields: [{ field: 'orders[2].order.expected_cod_vnd', code: 'INVALID' }],
    },
  },
];

describe('decodeBatchList (FEAT-SRC-02 Slice B4)', () => {
  it('decodes a valid batch list response', () => {
    const decoded = decodeBatchList(
      {
        data: [baseSummary],
        meta: { correlation_id: 'corr-list-1', page: 1, page_size: 20, has_more: true },
      },
      1,
      20
    );
    assert.ok(decoded);
    assert.equal(decoded.items.length, 1);
    assert.equal(decoded.items[0].batch_id, BATCH_ID);
    assert.equal(decoded.hasMore, true);
    assert.equal(decoded.correlationId, 'corr-list-1');
  });

  it('rejects mismatched page, extra keys, or inconsistent row counts', () => {
    assert.equal(
      decodeBatchList(
        {
          data: [baseSummary],
          meta: { correlation_id: 'corr-1', page: 2, page_size: 20, has_more: false },
        },
        1,
        20
      ),
      null
    );
    assert.equal(
      decodeBatchList(
        {
          data: [{ ...baseSummary, extra: true }],
          meta: { correlation_id: 'corr-1', page: 1, page_size: 20, has_more: false },
        },
        1,
        20
      ),
      null
    );
    assert.equal(
      decodeBatchList(
        {
          data: [{ ...baseSummary, row_count: 5 }],
          meta: { correlation_id: 'corr-1', page: 1, page_size: 20, has_more: false },
        },
        1,
        20
      ),
      null
    );
  });
});

describe('decodeBatchDetail (FEAT-SRC-02 Slice B4)', () => {
  it('decodes a valid batch detail envelope and drops unsafe field paths', () => {
    const decoded = decodeBatchDetail(
      {
        data: {
          ...baseSummary,
          rows: [
            baseRows[0],
            baseRows[1],
            {
              ...baseRows[2],
              error: {
                code: 'VALIDATION_ERROR',
                status: 400,
                fields: [
                  { field: 'orders[2].order.expected_cod_vnd', code: 'INVALID' },
                  { field: '<script>alert(1)</script>', code: 'INVALID' },
                ],
              },
            },
          ],
        },
        meta: { correlation_id: 'corr-detail-1' },
      },
      BATCH_ID
    );
    assert.ok(decoded);
    assert.equal(decoded.batch.rows.length, 3);
    assert.deepEqual(decoded.batch.rows[2].error?.fields, [
      { field: 'orders[2].order.expected_cod_vnd', code: 'INVALID' },
    ]);
  });

  it('rejects wrong batch_id, rejected row with order_id, or count mismatch', () => {
    assert.equal(
      decodeBatchDetail(
        { data: { ...baseSummary, rows: baseRows }, meta: { correlation_id: 'corr-1' } },
        '00000000-0000-4000-8000-0000000000b9'
      ),
      null
    );
    assert.equal(
      decodeBatchDetail(
        {
          data: {
            ...baseSummary,
            rows: [baseRows[0], baseRows[1], { ...baseRows[2], order_id: ORDER_1 }],
          },
          meta: { correlation_id: 'corr-1' },
        },
        BATCH_ID
      ),
      null
    );
    assert.equal(
      decodeBatchDetail(
        {
          data: { ...baseSummary, created: 2, replayed: 0, rows: baseRows },
          meta: { correlation_id: 'corr-1' },
        },
        BATCH_ID
      ),
      null
    );
  });
});

describe('historyFailureOf (FEAT-SRC-02 Slice B4)', () => {
  it('maps HTTP statuses and network failures to closed states', () => {
    assert.equal(historyFailureOf(401), 'expired');
    assert.equal(historyFailureOf(403), 'forbidden');
    assert.equal(historyFailureOf(404), 'not_found');
    assert.equal(historyFailureOf(400), 'invalid');
    assert.equal(historyFailureOf(503), 'unavailable');
    assert.equal(historyFailureOf(0), 'unavailable');
  });
});
