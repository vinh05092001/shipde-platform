import assert from 'node:assert/strict';
import {
  decodeRoutingPolicy,
  isRoutingPolicy,
  ROUTING_STRATEGIES,
} from '../features/routing-policy/routing-policy-api';

const CORR = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const POLICY_ID = '11111111-2222-4333-8444-555555555555';
const ACTOR_ID = '66666666-7777-4888-8999-000000000000';

const defaultPolicy = () => ({
  id: null,
  version: 0,
  source: 'DEFAULT',
  enabled: false,
  strategy: 'BALANCED',
  created_by: null,
  created_at: null,
});

const shopPolicy = (over: Record<string, unknown> = {}) => ({
  id: POLICY_ID,
  version: 2,
  source: 'SHOP',
  enabled: true,
  strategy: 'FASTEST',
  created_by: ACTOR_ID,
  created_at: '2026-12-05T10:30:00.000Z',
  ...over,
});

const wrap = (data: unknown, correlation_id: unknown = CORR) => ({
  data,
  meta: { correlation_id },
});

// Valid DEFAULT and SHOP payloads decode cleanly.
const decodedDefault = decodeRoutingPolicy(wrap(defaultPolicy()));
assert.ok(decodedDefault);
assert.equal(decodedDefault.version, 0);
assert.equal(decodedDefault.source, 'DEFAULT');
assert.equal(decodedDefault.enabled, false);
assert.equal(decodedDefault.strategy, 'BALANCED');

for (const strategy of ROUTING_STRATEGIES) {
  const decodedShop = decodeRoutingPolicy(wrap(shopPolicy({ strategy })));
  assert.ok(decodedShop, `strategy ${strategy} should decode`);
  assert.equal(decodedShop.strategy, strategy);
}

// Nullable created_by on SHOP policy is valid (e.g. system migration or anonymized actor).
assert.ok(decodeRoutingPolicy(wrap(shopPolicy({ created_by: null }))));

// Closed schema and invariants reject malformed payloads.
assert.equal(decodeRoutingPolicy(null), null);
assert.equal(decodeRoutingPolicy({ ...wrap(defaultPolicy()), extra: true }), null);
assert.equal(decodeRoutingPolicy(wrap(defaultPolicy(), '')), null);
assert.equal(decodeRoutingPolicy(wrap({ ...defaultPolicy(), extra: 1 })), null);
assert.equal(decodeRoutingPolicy(wrap({ ...defaultPolicy(), version: 1 })), null);
assert.equal(decodeRoutingPolicy(wrap({ ...defaultPolicy(), id: POLICY_ID })), null);
assert.equal(
  decodeRoutingPolicy(wrap({ ...defaultPolicy(), created_at: '2026-12-05T10:30:00Z' })),
  null
);
assert.equal(decodeRoutingPolicy(wrap(shopPolicy({ version: 0 }))), null);
assert.equal(decodeRoutingPolicy(wrap(shopPolicy({ version: 1.5 }))), null);
assert.equal(decodeRoutingPolicy(wrap(shopPolicy({ id: 'not-a-uuid' }))), null);
assert.equal(decodeRoutingPolicy(wrap(shopPolicy({ created_at: '2026-02-30T10:00:00Z' }))), null);
assert.equal(decodeRoutingPolicy(wrap(shopPolicy({ created_at: null }))), null);
assert.equal(decodeRoutingPolicy(wrap(shopPolicy({ enabled: 'true' }))), null);
assert.equal(decodeRoutingPolicy(wrap(shopPolicy({ strategy: 'RANDOM' }))), null);
assert.equal(isRoutingPolicy(shopPolicy({ source: 'REQUEST' })), false);

console.log('routing-policy decode tests passed');
