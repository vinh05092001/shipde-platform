import assert from 'node:assert/strict';
import {
  decodeExpectedReturns,
  isExpectedReturn,
} from '../features/expected-returns/expected-returns-api';

const CORR = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const SHIP_ID = '11111111-2222-4333-8444-555555555555';
const ORDER_ID = '22222222-3333-4444-8555-666666666666';
const REC_ID = '33333333-4444-4555-8666-777777777777';

const row = (over: Record<string, unknown> = {}) => ({
  shipment_id: SHIP_ID,
  order_id: ORDER_ID,
  order_code: 'DH-1001',
  carrier_code: 'GHN',
  tracking_code: 'GHN001001',
  current_status: 'RETURNING',
  warehouse_id: 'WH-HN-01',
  branch_id: 'BR-HN',
  returning_since: '2026-12-03T08:00:00.000Z',
  return_record_id: REC_ID,
  expected_return_at: '2026-12-06T08:00:00.000Z',
  ...over,
});

const wrap = (data: unknown[], meta: Record<string, unknown> = {}) => ({
  data,
  meta: { correlation_id: CORR, page: 1, page_size: 50, total: data.length, ...meta },
});

// Valid populated and empty queues decode cleanly.
const ok = decodeExpectedReturns(wrap([row()]), 1, 50);
assert.ok(ok);
assert.equal(ok.total, 1);
assert.equal(ok.items[0].tracking_code, 'GHN001001');

const empty = decodeExpectedReturns(wrap([]), 1, 50);
assert.ok(empty);
assert.equal(empty.total, 0);

// Nullable optional fields decode cleanly.
assert.ok(
  decodeExpectedReturns(
    wrap([
      row({
        current_status: 'RETURNED',
        warehouse_id: null,
        branch_id: null,
        returning_since: null,
        return_record_id: null,
        expected_return_at: null,
      }),
    ]),
    1,
    50
  )
);

// Rejects page/size mismatch, non-returning status, bad UUID/timestamp, extra keys.
assert.equal(decodeExpectedReturns(wrap([row()], { page: 2 }), 1, 50), null);
assert.equal(decodeExpectedReturns(wrap([row()], { total: 0 }), 1, 50), null);
assert.equal(decodeExpectedReturns(wrap([row({ current_status: 'DELIVERED' })]), 1, 50), null);
assert.equal(
  decodeExpectedReturns(wrap([row({ returning_since: '2026-02-30T08:00:00Z' })]), 1, 50),
  null
);
assert.equal(decodeExpectedReturns(wrap([{ ...row(), extra: true }]), 1, 50), null);
assert.equal(isExpectedReturn(row({ return_record_id: 'not-uuid' })), false);

console.log('expected-returns decode tests passed');
