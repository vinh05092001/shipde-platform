import assert from 'node:assert/strict';
import {
  decodeCarrierCircuits,
  isCarrierAccountCircuits,
} from '../features/carrier-isolation/carrier-isolation-api';

const CORR = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const ACC_1 = '11111111-2222-4333-8444-555555555555';
const ACC_2 = '22222222-3333-4444-8555-666666666666';

const openAccount = (over: Record<string, unknown> = {}) => ({
  carrier_account_id: ACC_1,
  carrier_code: 'GHN',
  state: 'OPEN',
  circuits: [
    {
      capability: 'CREATE_SHIPMENT',
      state: 'OPEN',
      consecutive_failures: 5,
      in_flight: 0,
      retry_after_seconds: 24,
    },
  ],
  ...over,
});

const closedAccount = () => ({
  carrier_account_id: ACC_2,
  carrier_code: 'GHTK',
  state: 'CLOSED',
  circuits: [],
});

const wrap = (data: unknown[], meta: Record<string, unknown> = {}) => ({
  data,
  meta: { correlation_id: CORR, page: 1, page_size: 50, ...meta },
});

// Valid open + closed accounts and empty list decode cleanly.
const ok = decodeCarrierCircuits(wrap([openAccount(), closedAccount()]), 1, 50);
assert.ok(ok);
assert.equal(ok.items.length, 2);
assert.equal(ok.items[0].state, 'OPEN');
assert.equal(ok.items[1].state, 'CLOSED');
assert.ok(decodeCarrierCircuits(wrap([]), 1, 50));

// Rejects OPEN account with empty circuits, bad state, negative counters, page mismatch, extra keys.
assert.equal(decodeCarrierCircuits(wrap([openAccount({ circuits: [] })]), 1, 50), null);
assert.equal(decodeCarrierCircuits(wrap([openAccount({ state: 'BROKEN' })]), 1, 50), null);
assert.equal(
  decodeCarrierCircuits(
    wrap([
      openAccount({
        circuits: [
          {
            capability: 'QUOTE',
            state: 'OPEN',
            consecutive_failures: -1,
            in_flight: 0,
            retry_after_seconds: 10,
          },
        ],
      }),
    ]),
    1,
    50
  ),
  null
);
assert.equal(decodeCarrierCircuits(wrap([closedAccount()], { page: 2 }), 1, 50), null);
assert.equal(decodeCarrierCircuits(wrap([{ ...closedAccount(), extra: 1 }]), 1, 50), null);
assert.equal(isCarrierAccountCircuits(openAccount({ carrier_account_id: 'not-uuid' })), false);

console.log('carrier-isolation decode tests passed');
