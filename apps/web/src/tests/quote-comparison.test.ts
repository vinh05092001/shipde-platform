import assert from 'node:assert/strict';
import {
  buildQuoteComparisonRequest,
  decodeQuoteComparison,
} from '../features/quote-comparison/quote-comparison-api';

const BASE_DRAFT = {
  originProvince: '79',
  originDistrict: '760',
  originWard: '26734',
  destProvince: '01',
  destDistrict: '001',
  destWard: '00001',
  weightGram: '800',
  declaredValueVnd: '300000',
  codVnd: '250000',
  lengthCm: '',
  widthCm: '',
  heightCm: '',
};

const built = buildQuoteComparisonRequest(BASE_DRAFT);
assert.equal(built.ok, true);
assert.equal(buildQuoteComparisonRequest({ ...BASE_DRAFT, lengthCm: '20' }).ok, false);

const VALID_COMPARISON = {
  results: [
    {
      carrier_account_id: '11111111-1111-4111-8111-111111111111',
      carrier_code: 'GHN',
      availability: 'AVAILABLE',
      reason_code: null,
      latency_ms: 210,
      options: [
        {
          service_code: 'ECO',
          total_fee_vnd: 22000,
          expires_at: '2026-12-06T12:00:00.000Z',
          sla_days: null,
        },
      ],
    },
    {
      carrier_account_id: '22222222-2222-4222-8222-222222222222',
      carrier_code: 'GHTK',
      availability: 'UNKNOWN_ERROR',
      reason_code: 'TIMEOUT',
      latency_ms: 5000,
      options: [],
    },
  ],
  truncated: false,
  compared_at: '2026-12-06T01:00:00.000Z',
  options: [
    {
      carrier_account_id: '11111111-1111-4111-8111-111111111111',
      carrier_code: 'GHN',
      service_code: 'ECO',
      total_fee_vnd: 22000,
      sla_days: null,
      expires_at: '2026-12-06T12:00:00.000Z',
      balanced_score: null,
      badges: ['CHEAPEST'],
      historical_performance: null,
    },
    {
      carrier_account_id: '33333333-3333-4333-8333-333333333333',
      carrier_code: 'VIETTEL_POST',
      service_code: 'EXP',
      total_fee_vnd: 35000,
      sla_days: { min_days: 1, max_days: 2 },
      expires_at: '2026-12-06T12:00:00.000Z',
      balanced_score: 75,
      badges: ['FASTEST', 'BALANCED'],
      historical_performance: null,
    },
  ],
  history: {
    available: false,
    reason_code: 'PERFORMANCE_SOURCE_UNAVAILABLE',
  },
};

const decoded = decodeQuoteComparison(VALID_COMPARISON);
assert.ok(decoded);
assert.equal(decoded.options.length, 2);

// D3 invariant: option without SLA cannot have FASTEST, BALANCED, or balanced_score
assert.equal(
  decodeQuoteComparison({
    ...VALID_COMPARISON,
    options: [{ ...VALID_COMPARISON.options[0], badges: ['FASTEST'] }],
  }),
  null
);
assert.equal(
  decodeQuoteComparison({
    ...VALID_COMPARISON,
    options: [{ ...VALID_COMPARISON.options[0], balanced_score: 50 }],
  }),
  null
);
assert.equal(decodeQuoteComparison({ ...VALID_COMPARISON, extra: 1 }), null);

console.log('quote-comparison decode tests passed');
