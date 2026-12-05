import assert from 'node:assert/strict';
import {
  decodeRecommendationWeights,
  isRecommendationWeights,
  parseWeightInput,
} from '../features/recommendation-weights/recommendation-weights-api';

const CORR = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const WEIGHTS_ID = '11111111-2222-4333-8444-555555555555';
const ACTOR_ID = '66666666-7777-4888-8999-000000000000';

const defaultWeights = () => ({
  id: null,
  version: 0,
  source: 'DEFAULT',
  cost_weight: 50,
  speed_weight: 30,
  reliability_weight: 20,
  created_by: null,
  created_at: null,
});

const shopWeights = (over: Record<string, unknown> = {}) => ({
  id: WEIGHTS_ID,
  version: 2,
  source: 'SHOP',
  cost_weight: 70,
  speed_weight: 20,
  reliability_weight: 10,
  created_by: ACTOR_ID,
  created_at: '2026-12-05T10:30:00.000Z',
  ...over,
});

const wrap = (data: unknown, correlation_id: unknown = CORR) => ({
  data,
  meta: { correlation_id },
});

// Valid DEFAULT and SHOP payloads decode cleanly.
const decodedDefault = decodeRecommendationWeights(wrap(defaultWeights()));
assert.ok(decodedDefault);
assert.equal(decodedDefault.version, 0);
assert.equal(decodedDefault.source, 'DEFAULT');
assert.equal(decodedDefault.cost_weight, 50);

const decodedShop = decodeRecommendationWeights(wrap(shopWeights()));
assert.ok(decodedShop);
assert.equal(decodedShop.version, 2);
assert.equal(
  decodedShop.cost_weight + decodedShop.speed_weight + decodedShop.reliability_weight,
  100
);

// Zero weights summing to 100 and nullable created_by are valid.
assert.ok(
  decodeRecommendationWeights(
    wrap(
      shopWeights({ cost_weight: 100, speed_weight: 0, reliability_weight: 0, created_by: null })
    )
  )
);

// Closed schema and invariants reject malformed payloads.
assert.equal(decodeRecommendationWeights(null), null);
assert.equal(decodeRecommendationWeights({ ...wrap(defaultWeights()), extra: true }), null);
assert.equal(decodeRecommendationWeights(wrap(defaultWeights(), '')), null);
assert.equal(decodeRecommendationWeights(wrap({ ...defaultWeights(), extra: 1 })), null);
assert.equal(decodeRecommendationWeights(wrap({ ...defaultWeights(), cost_weight: 51 })), null);
assert.equal(decodeRecommendationWeights(wrap({ ...defaultWeights(), version: 1 })), null);
assert.equal(decodeRecommendationWeights(wrap(shopWeights({ version: 0 }))), null);
assert.equal(
  decodeRecommendationWeights(wrap(shopWeights({ cost_weight: 70.5, speed_weight: 19.5 }))),
  null
);
assert.equal(
  decodeRecommendationWeights(
    wrap(shopWeights({ cost_weight: -10, speed_weight: 100, reliability_weight: 10 }))
  ),
  null
);
assert.equal(decodeRecommendationWeights(wrap(shopWeights({ id: 'bad-id' }))), null);
assert.equal(
  decodeRecommendationWeights(wrap(shopWeights({ created_at: '2026-02-30T10:00:00Z' }))),
  null
);
assert.equal(isRecommendationWeights(shopWeights({ source: 'CUSTOM' })), false);

// Input parser enforces whole integers 0..100.
assert.equal(parseWeightInput('0'), 0);
assert.equal(parseWeightInput('100'), 100);
assert.equal(parseWeightInput(' 45 '), 45);
assert.equal(parseWeightInput('-1'), null);
assert.equal(parseWeightInput('101'), null);
assert.equal(parseWeightInput('50.5'), null);
assert.equal(parseWeightInput(''), null);

console.log('recommendation-weights decode tests passed');
