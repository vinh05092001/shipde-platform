import assert from 'node:assert/strict';
import {
  decodeHandoverResponse,
  decodeReturnCustody,
  isReturnCustodyEvent,
} from '../features/return-custody/return-custody-api';

const CORR = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const RET_ID = '11111111-2222-4333-8444-555555555555';
const USER_A = '22222222-3333-4444-8555-666666666666';
const USER_B = '33333333-4444-4555-8666-777777777777';

const event1 = {
  seq: 1,
  event_type: 'HANDOVER',
  actor_user_id: USER_A,
  from_user_id: null,
  to_user_id: USER_B,
  occurred_at: '2026-12-05T09:00:00.123Z',
  prev_hash: null,
  event_hash: 'aaaa1111bbbb2222cccc3333dddd4444',
};

const event2 = {
  seq: 2,
  event_type: 'ACCESS',
  actor_user_id: USER_A,
  from_user_id: null,
  to_user_id: null,
  occurred_at: '2026-12-05T09:05:00.456Z',
  prev_hash: event1.event_hash,
  event_hash: 'eeee5555ffff66660000777711118888',
};

const custodyBody = (
  over: Record<string, unknown> = {},
  metaOver: Record<string, unknown> = {}
) => ({
  data: {
    return_id: RET_ID,
    current_holder_user_id: USER_B,
    page_chain_intact: true,
    events: [event2, event1],
    ...over,
  },
  meta: { correlation_id: CORR, page: 1, page_size: 20, as_of_seq: 2, ...metaOver },
});

// Valid custody page and handover response decode cleanly.
const ok = decodeReturnCustody(custodyBody(), 1, 20);
assert.ok(ok);
assert.equal(ok.asOfSeq, 2);
assert.equal(ok.custody.page_chain_intact, true);
assert.equal(ok.custody.events.length, 2);

const handoverOk = decodeHandoverResponse({
  data: event1,
  meta: { correlation_id: CORR, replayed: false },
});
assert.ok(handoverOk);
assert.equal(handoverOk.replayed, false);

// Rejects broken seq/prev_hash rules, ACCESS carrying holders, HANDOVER missing recipient, extra keys.
assert.equal(isReturnCustodyEvent({ ...event1, prev_hash: 'should-be-null' }), false);
assert.equal(isReturnCustodyEvent({ ...event2, prev_hash: null }), false);
assert.equal(isReturnCustodyEvent({ ...event2, to_user_id: USER_B }), false);
assert.equal(isReturnCustodyEvent({ ...event1, to_user_id: null }), false);
assert.equal(decodeReturnCustody(custodyBody({}, { as_of_seq: 0 }), 1, 20), null);
assert.equal(decodeReturnCustody(custodyBody({}, { page: 2 }), 1, 20), null);
assert.equal(decodeReturnCustody({ ...custodyBody(), extra: 1 }, 1, 20), null);
assert.equal(
  decodeHandoverResponse({ data: event2, meta: { correlation_id: CORR, replayed: false } }),
  null
);

console.log('return-custody decode tests passed');
