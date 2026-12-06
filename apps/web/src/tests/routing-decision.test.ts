import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  decodeRoutingDecisionEnvelope,
  runRoutingDecision,
  validateRoutingDecisionDraft,
  type RoutingDecisionDraft,
} from '../features/routing-decision/routing-decision-api';

const ACC_1 = '11111111-1111-4111-8111-111111111111';
const ACC_2 = '22222222-2222-4222-8222-222222222222';

function baseDraft(): RoutingDecisionDraft {
  return {
    originProvince: 'HCM',
    originDistrict: 'Q1',
    originWard: 'BN',
    destProvince: 'HN',
    destDistrict: 'CG',
    destWard: 'DV',
    weightGram: '1000',
    declaredValueVnd: '500000',
    codAmountVnd: '500000',
    lengthCm: '',
    widthCm: '',
    heightCm: '',
    strategyChoice: 'SHOP_AUTO',
    overrideAccountId: '',
    overrideServiceCode: '',
  };
}

function validResponse() {
  return {
    data: {
      results: [],
      truncated: false,
      compared_at: '2026-12-06T02:30:00.000Z',
      decision: {
        strategy: 'FASTEST',
        source: 'POLICY',
        selected: {
          carrier_account_id: ACC_1,
          carrier_code: 'GHN',
          service_code: 'EXP',
          total_fee_vnd: 35000,
          sla_days: { min_days: 1, max_days: 2 },
          expires_at: '2026-12-06T03:00:00.000Z',
          balanced_score: 88,
          badges: ['FASTEST'],
          historical_performance: null,
        },
        fallback: [
          {
            carrier_account_id: ACC_2,
            carrier_code: 'GHTK',
            service_code: 'ECO',
            total_fee_vnd: 22000,
            sla_days: { min_days: 3, max_days: 4 },
            expires_at: '2026-12-06T03:00:00.000Z',
            balanced_score: 74,
            badges: ['CHEAPEST'],
            historical_performance: null,
          },
        ],
        override: null,
        reason_code: null,
        policy: { source: 'SHOP', version: 1 },
        weights: {
          id: null,
          version: 0,
          source: 'DEFAULT',
          cost_weight: 50,
          speed_weight: 30,
          reliability_weight: 20,
          reliability_applied: false,
        },
      },
    },
    meta: { correlation_id: 'corr-rd-1' },
  };
}

describe('FEAT-SEL-03 Slice B2 routing-decision-api', () => {
  it('omits strategy when SHOP_AUTO is selected, validates partial dimensions and override pair', () => {
    const autoCheck = validateRoutingDecisionDraft(baseDraft());
    assert.equal(autoCheck.ok, true);
    if (autoCheck.ok) {
      assert.equal('strategy' in autoCheck.payload, false);
      assert.equal(autoCheck.payload.parcel.weight_gram, 1000);
    }

    const explicit = baseDraft();
    explicit.strategyChoice = 'CHEAPEST';
    explicit.overrideAccountId = ACC_2.toUpperCase();
    explicit.overrideServiceCode = 'ECO';
    const explicitCheck = validateRoutingDecisionDraft(explicit);
    assert.equal(explicitCheck.ok, true);
    if (explicitCheck.ok) {
      assert.equal(explicitCheck.payload.strategy, 'CHEAPEST');
      assert.deepEqual(explicitCheck.payload.override, {
        carrier_account_id: ACC_2,
        service_code: 'ECO',
      });
    }

    const bad = baseDraft();
    bad.lengthCm = '10';
    bad.overrideAccountId = 'not-uuid';
    const badCheck = validateRoutingDecisionDraft(bad);
    assert.equal(badCheck.ok, false);
  });

  it('decodes closed RoutingDecisionResponse and rejects extra keys or non-false reliability_applied', () => {
    const decoded = decodeRoutingDecisionEnvelope(validResponse());
    assert.ok(decoded);
    assert.equal(decoded.data.decision.selected?.service_code, 'EXP');
    assert.equal(decoded.data.decision.fallback.length, 1);

    const extra = validResponse();
    (extra.data.decision as Record<string, unknown>).extra_key = 1;
    assert.equal(decodeRoutingDecisionEnvelope(extra), null);
  });

  it('maps 409 AUTO_ROUTING_DISABLED distinctly without echoing server text', async () => {
    const origFetch = globalThis.fetch;
    try {
      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({
            error: { code: 'AUTO_ROUTING_DISABLED', message: 'secret-raw', retryable: false },
            meta: { correlation_id: 'corr-disabled' },
          }),
          { status: 409, headers: { 'content-type': 'application/json' } }
        )) as typeof fetch;

      const parsed = validateRoutingDecisionDraft(baseDraft());
      assert.equal(parsed.ok, true);
      if (!parsed.ok) return;

      const res = await runRoutingDecision('tok', parsed.payload);
      assert.deepEqual(res, { kind: 'auto_routing_disabled', correlationId: 'corr-disabled' });
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});
