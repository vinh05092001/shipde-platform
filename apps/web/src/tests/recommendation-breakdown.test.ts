import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { RecommendationWeights } from '@shipde/contracts';
import type { ComparedQuoteOption } from '../features/quote-comparison/quote-comparison-api';
import {
  buildRecommendationBreakdown,
  computeEffectiveWeights,
} from '../features/recommendation-breakdown/recommendation-breakdown-api';

const ACC_1 = '11111111-1111-4111-8111-111111111111';
const ACC_2 = '22222222-2222-4222-8222-222222222222';
const ACC_3 = '33333333-3333-4333-8333-333333333333';

const OPTIONS: ComparedQuoteOption[] = [
  {
    carrier_account_id: ACC_1,
    carrier_code: 'GHN',
    service_code: 'EXP',
    total_fee_vnd: 40000,
    sla_days: { min_days: 1, max_days: 1 },
    expires_at: '2026-12-06T05:00:00Z',
    balanced_score: 50,
    badges: ['FASTEST'],
    historical_performance: null,
  },
  {
    carrier_account_id: ACC_2,
    carrier_code: 'GHTK',
    service_code: 'ECO',
    total_fee_vnd: 20000,
    sla_days: { min_days: 3, max_days: 4 },
    expires_at: '2026-12-06T05:00:00Z',
    balanced_score: 50,
    badges: ['CHEAPEST'],
    historical_performance: null,
  },
  {
    carrier_account_id: ACC_3,
    carrier_code: 'JT',
    service_code: 'NO_SLA',
    total_fee_vnd: 25000,
    sla_days: null,
    expires_at: '2026-12-06T05:00:00Z',
    balanced_score: null,
    badges: [],
    historical_performance: null,
  },
];

describe('FEAT-SEL-02 Slice B2 recommendation-breakdown', () => {
  it('matches the server comparison when the cheapest option has no SLA', () => {
    // Same fees and SLA bounds as AC-SEL-01-01 in quote-comparison.unit.spec.ts.
    const options = [
      { ...OPTIONS[1], sla_days: { min_days: 4, max_days: 6 } },
      {
        ...OPTIONS[0],
        service_code: 'STD',
        total_fee_vnd: 30000,
        sla_days: { min_days: 2, max_days: 3 },
      },
      { ...OPTIONS[0], total_fee_vnd: 50000 },
      { ...OPTIONS[2], total_fee_vnd: 18000 },
    ];
    const { rows } = buildRecommendationBreakdown(options, {
      id: ACC_1,
      version: 1,
      source: 'SHOP',
      cost_weight: 50,
      speed_weight: 50,
      reliability_weight: 0,
      created_by: ACC_2,
      created_at: '2026-12-06T01:00:00Z',
    });
    assert.deepEqual(
      rows.map((r) => [r.option.service_code, r.weightedScore, r.priceScore, r.speedScore]),
      [
        ['STD', 63, 67, 60],
        ['ECO', 50, 100, 0],
        ['EXP', 50, 0, 100],
        ['NO_SLA', null, 100, null],
      ]
    );
  });

  it('renormalizes cost and speed weights under BR-SEL-03 and falls back to 50/50 when both are 0', () => {
    const shopWeights: RecommendationWeights = {
      id: ACC_1,
      version: 2,
      source: 'SHOP',
      cost_weight: 70,
      speed_weight: 20,
      reliability_weight: 10,
      created_by: ACC_2,
      created_at: '2026-12-06T01:00:00Z',
    };
    const eff = computeEffectiveWeights(shopWeights);
    assert.equal(eff.reliabilityApplied, false);
    assert.equal(eff.fallbackEqualWeights, false);
    assert.equal(eff.effectiveCostPct, 77.8);
    assert.equal(eff.effectiveSpeedPct, 22.2);

    const reliabilityOnly: RecommendationWeights = {
      ...shopWeights,
      cost_weight: 0,
      speed_weight: 0,
      reliability_weight: 100,
    };
    const effFallback = computeEffectiveWeights(reliabilityOnly);
    assert.equal(effFallback.fallbackEqualWeights, true);
    assert.equal(effFallback.effectiveCostPct, 50);
    assert.equal(effFallback.effectiveSpeedPct, 50);
  });

  it('ranks weighted options with transparent reasons and places untimed options last without a weighted score', () => {
    const costHeavy: RecommendationWeights = {
      id: ACC_1,
      version: 2,
      source: 'SHOP',
      cost_weight: 70,
      speed_weight: 20,
      reliability_weight: 10,
      created_by: ACC_2,
      created_at: '2026-12-06T01:00:00Z',
    };
    const breakdown = buildRecommendationBreakdown(OPTIONS, costHeavy);
    assert.equal(breakdown.rows.length, 3);
    assert.equal(breakdown.rows[0].option.service_code, 'ECO');
    assert.equal(breakdown.rows[0].isTopWeighted, true);
    assert.equal(breakdown.rows[0].weightedScore, 78);
    assert.equal(breakdown.rows[1].option.service_code, 'EXP');
    assert.equal(breakdown.rows[1].weightedScore, 22);
    assert.equal(breakdown.rows[2].option.service_code, 'NO_SLA');
    assert.equal(breakdown.rows[2].weightedScore, null);
    assert.equal(
      breakdown.rows[2].reasons.some((r) => r.includes('SLA')),
      true
    );
  });
});
