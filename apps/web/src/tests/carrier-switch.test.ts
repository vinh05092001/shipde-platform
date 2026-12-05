import assert from 'node:assert/strict';
import {
  BLOCKED_REASON_LABELS,
  decodeCarrierSwitchPlan,
  isCarrierSwitchPlan,
} from '../features/carrier-switch/carrier-switch-api';

const CORR = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const SHIPMENT_ID = '11111111-2222-4333-8444-555555555555';
const CURRENT_ACC = '22222222-3333-4444-8555-666666666666';
const TARGET_ACC = '33333333-4444-4555-8666-777777777777';

const switchablePlan = (over: Record<string, unknown> = {}) => ({
  shipment_id: SHIPMENT_ID,
  shipment_version: 2,
  carrier_account_id: CURRENT_ACC,
  carrier_code: 'GHN',
  status: 'PICKING',
  stage: 'BEFORE_PICKUP',
  switchable: true,
  blocked_reason: null,
  accounts: [{ account_id: TARGET_ACC, carrier_code: 'GHTK', outcome: 'READY' }],
  ...over,
});

const wrap = (data: unknown, correlation_id: unknown = CORR) => ({
  data,
  meta: { correlation_id },
});

// Valid switchable and blocked plans decode cleanly.
const ok = decodeCarrierSwitchPlan(wrap(switchablePlan()));
assert.ok(ok);
assert.equal(ok.plan.switchable, true);
assert.equal(ok.plan.accounts.length, 1);

const blocked = decodeCarrierSwitchPlan(
  wrap(
    switchablePlan({
      status: 'IN_TRANSIT',
      stage: 'AFTER_PICKUP',
      switchable: false,
      blocked_reason: 'AFTER_PICKUP',
      accounts: [],
    })
  )
);
assert.ok(blocked);
assert.equal(BLOCKED_REASON_LABELS[blocked.plan.blocked_reason!], 'Đã bàn giao cho hãng');

// Contradictory switchable / stage / reason invariants fail closed.
assert.equal(
  decodeCarrierSwitchPlan(wrap(switchablePlan({ blocked_reason: 'AFTER_PICKUP' }))),
  null
);
assert.equal(
  decodeCarrierSwitchPlan(
    wrap(
      switchablePlan({
        accounts: [
          { account_id: TARGET_ACC, carrier_code: 'GHTK', outcome: 'CARRIER_UNSUPPORTED' },
        ],
      })
    )
  ),
  null
);
assert.equal(
  decodeCarrierSwitchPlan(
    wrap(
      switchablePlan({
        stage: 'AFTER_PICKUP',
        switchable: false,
        blocked_reason: 'NO_USABLE_ACCOUNT',
        accounts: [],
      })
    )
  ),
  null
);
assert.equal(
  decodeCarrierSwitchPlan(
    wrap(switchablePlan({ stage: 'CLOSED', switchable: false, blocked_reason: 'AFTER_PICKUP' }))
  ),
  null
);
assert.equal(decodeCarrierSwitchPlan(wrap(switchablePlan({ shipment_version: 0 }))), null);
assert.equal(decodeCarrierSwitchPlan(wrap({ ...switchablePlan(), extra: true })), null);
assert.equal(decodeCarrierSwitchPlan({ ...wrap(switchablePlan()), extra: 1 }), null);
assert.equal(isCarrierSwitchPlan(switchablePlan({ carrier_code: 'UNKNOWN' })), false);

console.log('carrier-switch decode tests passed');
