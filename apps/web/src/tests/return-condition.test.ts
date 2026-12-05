import assert from 'node:assert/strict';
import {
  decodeConditionChecklist,
  decodeConditionRecord,
  parseQuantityInput,
} from '../features/return-condition/return-condition-api';

const CORR = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const CHECK_ID = '11111111-2222-4333-8444-555555555555';
const RECEIPT_ID = '22222222-3333-4444-8555-666666666666';
const SHIP_ID = '33333333-4444-4555-8666-777777777777';
const USER_A = '44444444-5555-4666-8777-888888888888';
const USER_B = '55555555-6666-4777-8888-999999999999';

const checklist = (over: Record<string, unknown> = {}) => ({
  id: CHECK_ID,
  receipt_id: RECEIPT_ID,
  shipment_id: SHIP_ID,
  waybill: 'GHN123456',
  package: 'INTACT',
  seal: 'INTACT',
  item: 'MATCHES',
  damage: 'NONE',
  quantity: { received: 3, expected: 3, result: 'MATCH' },
  outcome: 'OK',
  issues: [],
  checked_at: '2026-12-05T10:00:00.000Z',
  checked_by: USER_A,
  ...over,
});

const record = (over: Record<string, unknown> = {}) => ({
  checklist: checklist(),
  revision: 1,
  corrected_at: null,
  corrected_by: null,
  corrections: [],
  ...over,
});

const wrap = (data: unknown) => ({ data, meta: { correlation_id: CORR } });

// Valid checklist and v1 / v2 records decode cleanly.
assert.ok(decodeConditionChecklist(wrap(checklist())));
assert.ok(decodeConditionRecord(wrap(record())));
assert.ok(
  decodeConditionRecord(
    wrap(
      record({
        checklist: checklist({
          damage: 'MINOR',
          outcome: 'ISSUE',
          issues: ['GOODS_DAMAGED'],
        }),
        revision: 2,
        corrected_at: '2026-12-05T11:00:00.000Z',
        corrected_by: USER_B,
        corrections: [
          {
            revision: 2,
            reason: 'MISREAD',
            previous: {
              package: 'INTACT',
              seal: 'INTACT',
              item: 'MATCHES',
              received_quantity: 3,
              damage: 'NONE',
              outcome: 'OK',
            },
            corrected_at: '2026-12-05T11:00:00.000Z',
            corrected_by: USER_B,
          },
        ],
      })
    )
  )
);

// Rejects EMPTY with non-zero quantity, OK with non-empty issues, v2 without corrections, extra keys.
assert.equal(
  decodeConditionChecklist(
    wrap(checklist({ item: 'EMPTY', quantity: { received: 1, expected: 1, result: 'MATCH' } }))
  ),
  null
);
assert.equal(
  decodeConditionChecklist(wrap(checklist({ outcome: 'OK', issues: ['GOODS_DAMAGED'] }))),
  null
);
assert.equal(decodeConditionRecord(wrap(record({ revision: 2 }))), null);
assert.equal(decodeConditionRecord({ ...wrap(record()), extra: 1 }), null);

// Quantity input parser enforces whole integers 0..99999.
assert.equal(parseQuantityInput('0'), 0);
assert.equal(parseQuantityInput('99999'), 99999);
assert.equal(parseQuantityInput('100000'), null);
assert.equal(parseQuantityInput('-1'), null);
assert.equal(parseQuantityInput('3.5'), null);

console.log('return-condition decode tests passed');
