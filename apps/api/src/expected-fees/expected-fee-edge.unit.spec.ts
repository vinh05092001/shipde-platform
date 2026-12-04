import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chargeableWeight, pickTier, type TierRow } from './expected-fee-calc';
import { expectedFeeView, type FeeShipmentRow, type RateCardRow } from './expected-fee-view';

const tier = (from: number, to: number, base: bigint): TierRow => ({
  weight_from_g: from,
  weight_to_g: to,
  base_fee: base,
  step_fee: 0n,
  step_weight_g: 0,
});
const card: RateCardRow = {
  id: '0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f',
  version: 1,
  effective_from: new Date('2026-11-01T00:00:00Z'),
  effective_to: null,
  volumetric_divisor: 5000,
};
const shipment: FeeShipmentRow = {
  id: '0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c0c',
  carrier_code: 'GHN',
  tracking_code: 'GHN123',
  charged_weight_g: null,
  declared_weight_g: 500,
  dimensions: null,
};
const run = (over: Partial<Parameters<typeof expectedFeeView>[0]>) => {
  const v = expectedFeeView({
    shipment,
    cards: [card],
    route: 'INTRA_PROVINCE',
    tiers: [tier(0, 500, 16_500n)],
    ...over,
  });
  return [v.status, ...v.reasons];
};

test('AC-AUD-01-04 D7 an empty or reversed band in the route is TIER_INVALID, never NO_TIER', () => {
  assert.deepEqual(run({ tiers: [tier(500, 500, 1n)] }), ['RATE_AMBIGUOUS', 'TIER_INVALID']);
  assert.deepEqual(run({ tiers: [tier(0, 500, 1n), tier(800, 600, 1n)] }), [
    'RATE_AMBIGUOUS',
    'TIER_INVALID',
  ]);
  const pick = pickTier([tier(500, 500, 1n)], 500);
  assert.ok(!pick.ok && pick.reason === 'TIER_INVALID');
});

test('AC-AUD-01-02 D5 a volumetric weight above every tier is kept, never replaced by declared', () => {
  const dimensions = { length: 3000, width: 3000, height: 3000 };
  const w = chargeableWeight({ charged_weight_g: null, declared_weight_g: 500, dimensions }, 5000);
  assert.deepEqual([w.basis, w.chargeable_g], ['VOLUMETRIC', 5_400_000_000]);
  const big = { length: 10_000, width: 10_000, height: 10_000 };
  const max = chargeableWeight(
    { charged_weight_g: null, declared_weight_g: 1, dimensions: big },
    1
  );
  assert.equal(max.chargeable_g, 1e15);
  assert.deepEqual(run({ shipment: { ...shipment, dimensions } }), ['NO_RATE', 'NO_TIER']);
});

test('AC-AUD-01-04 D5 an unusable card divisor with usable dimensions is RATE_CARD_INVALID', () => {
  const dimensions = { length: 30, width: 20, height: 20 };
  for (const volumetric_divisor of [0, -5000])
    assert.deepEqual(
      run({ shipment: { ...shipment, dimensions }, cards: [{ ...card, volumetric_divisor }] }),
      ['RATE_AMBIGUOUS', 'RATE_CARD_INVALID']
    );
  // Without dimensions the divisor is never needed (BR-AUD-02).
  assert.deepEqual(run({ cards: [{ ...card, volumetric_divisor: 0 }] }), ['CALCULATED']);
  // A large divisor is exact in BigInt: 12,000 cm3 x 1000 / 1,000,000 = 12 g.
  const w = chargeableWeight({ charged_weight_g: null, declared_weight_g: 0, dimensions }, 1e6);
  assert.equal(w.volumetric_g, 12);
});

test('AC-AUD-01-04 D8 a missing card never hides a weight or dimensions that are missing too', () => {
  const none = { ...shipment, declared_weight_g: 0 };
  assert.deepEqual(run({ cards: [], shipment: none }), [
    'NO_RATE',
    'NO_RATE_CARD',
    'WEIGHT_MISSING',
  ]);
  assert.deepEqual(run({ cards: [card, card], shipment: none }), [
    'RATE_AMBIGUOUS',
    'RATE_CARD_OVERLAP',
    'WEIGHT_MISSING',
  ]);
  const bad = { ...none, dimensions: { length: 1 } };
  assert.deepEqual(run({ cards: [], shipment: bad }), [
    'NO_RATE',
    'NO_RATE_CARD',
    'DIMENSIONS_INVALID',
    'WEIGHT_MISSING',
  ]);
  // Valid dimensions could still give a weight once a card names the divisor: not conclusive.
  const dims = { ...none, dimensions: { length: 30, width: 20, height: 20 } };
  assert.deepEqual(run({ cards: [], shipment: dims }), ['NO_RATE', 'NO_RATE_CARD']);
});

test('AC-AUD-01-04 D7/D8 an earlier failure never hides an invalid tier table of the route', () => {
  const none = { ...shipment, declared_weight_g: 0 };
  const v = expectedFeeView({
    shipment: none,
    cards: [card],
    route: 'INTRA_PROVINCE',
    tiers: [tier(500, 500, 1n)],
  });
  assert.deepEqual([v.status, ...v.reasons], ['DATA_INCOMPLETE', 'WEIGHT_MISSING', 'TIER_INVALID']);
  assert.deepEqual([v.expected_total, v.components], [null, []]);
  const many = Array.from({ length: 201 }, (_, i) => tier(i * 10, i * 10 + 10, 1n));
  assert.deepEqual(run({ shipment: none, tiers: many }), [
    'DATA_INCOMPLETE',
    'WEIGHT_MISSING',
    'TOO_MANY_TIERS',
  ]);
  // Review mq2: 201 tiers with an empty band report both table faults, not only the count.
  assert.deepEqual(run({ shipment: none, tiers: [...many.slice(1), tier(500, 500, 1n)] }), [
    'DATA_INCOMPLETE',
    'WEIGHT_MISSING',
    'TOO_MANY_TIERS',
    'TIER_INVALID',
  ]);
  const dimensions = { length: 30, width: 20, height: 20 };
  assert.deepEqual(
    run({
      shipment: { ...shipment, dimensions },
      cards: [{ ...card, volumetric_divisor: 0 }],
      tiers: [tier(800, 600, 1n)],
    }),
    ['RATE_AMBIGUOUS', 'RATE_CARD_INVALID', 'TIER_INVALID']
  );
});
