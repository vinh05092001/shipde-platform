import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  decodeAuditRun,
  generateAuditIdempotencyKey,
  isValidIdempotencyKey,
  validateCreateAuditRunArgs,
} from '../features/audit-runs/audit-runs-api';

const SHIPMENT_ID = '11111111-1111-4111-8111-111111111111';
const RUN_1_ID = '22222222-2222-4222-8222-222222222222';
const RUN_2_ID = '33333333-3333-4333-8333-333333333333';
const ORDER_ID = '44444444-4444-4444-8444-444444444444';
const ACCOUNT_ID = '55555555-5555-4555-8555-555555555555';
const RATE_CARD_ID = '66666666-6666-4666-8666-666666666666';
const ACTOR_ID = '77777777-7777-4777-8777-777777777777';
const HASH_A = 'a'.repeat(64);

function sampleRun(overrides: Record<string, unknown> = {}) {
  return {
    id: RUN_1_ID,
    shipment_id: SHIPMENT_ID,
    run_number: 1,
    previous_run_id: null,
    rule_set: 'EXPECTED_BASE_FREIGHT',
    rule_version: 1,
    input_snapshot_hash: HASH_A,
    created_by: ACTOR_ID,
    created_at: '2026-12-05T10:00:00.000Z',
    inputs: {
      shipment: {
        id: SHIPMENT_ID,
        tracking_code: 'GHN123456',
        carrier_code: 'GHN',
        carrier_account_id: ACCOUNT_ID,
        created_at: '2026-12-05T09:00:00.000Z',
        declared_weight_g: 800,
        charged_weight_g: 1000,
        dimensions: { length: 20, width: 15, height: 10 },
      },
      origin: { warehouse_id: 'wh-1', province: '79' },
      destination: { order_id: ORDER_ID, province: '01' },
      route_type: 'INTER_PROVINCE',
    },
    rules: {
      rule_set: 'EXPECTED_BASE_FREIGHT',
      rule_version: 1,
      rate_date: '2026-12-05',
      rate_cards: [
        {
          id: RATE_CARD_ID,
          version: 1,
          effective_from: '2026-01-01',
          effective_to: null,
          volumetric_divisor: 5000,
        },
      ],
      tiers: [
        {
          weight_from_g: 0,
          weight_to_g: 1000,
          base_fee: 28000,
          step_fee: 5000,
          step_weight_g: 500,
        },
      ],
    },
    result: {
      shipment_id: SHIPMENT_ID,
      carrier_code: 'GHN',
      tracking_code: 'GHN123456',
      status: 'CALCULATED',
      reasons: [],
      authoritative: false,
      rate_card: {
        id: RATE_CARD_ID,
        version: 1,
        effective_from: '2026-01-01',
        effective_to: null,
        volumetric_divisor: 5000,
      },
      route_type: 'INTER_PROVINCE',
      weight: {
        basis: 'CARRIER_CHARGED',
        chargeable_g: 1000,
        carrier_charged_g: 1000,
        declared_g: 800,
        volumetric_g: 600,
      },
      components: [
        {
          code: 'BASE_FREIGHT',
          amount: 28000,
          tier: {
            weight_from_g: 0,
            weight_to_g: 1000,
            base_fee: 28000,
            step_fee: 5000,
            step_weight_g: 500,
            steps: 0,
          },
        },
      ],
      uncovered_components: ['SURCHARGE', 'COD_FEE', 'VAT'],
      expected_total: 28000,
    },
    ...overrides,
  };
}

describe('audit-runs-api', () => {
  it('validates shipment UUID and Idempotency-Key constraints', () => {
    const key = generateAuditIdempotencyKey();
    assert.equal(isValidIdempotencyKey(key), true);
    assert.deepEqual(validateCreateAuditRunArgs(SHIPMENT_ID, key), {
      shipmentId: SHIPMENT_ID,
      idempotencyKey: key,
    });
    assert.equal('error' in validateCreateAuditRunArgs('not-a-uuid', key), true);
    assert.equal('error' in validateCreateAuditRunArgs(SHIPMENT_ID, 'short-key'), true);
    assert.equal(
      'error' in validateCreateAuditRunArgs(SHIPMENT_ID, 'has space in key 12345'),
      true
    );
  });

  it('decodes valid run #1 and linked rerun #2', () => {
    const run1 = decodeAuditRun(sampleRun());
    assert.equal(run1.run_number, 1);
    assert.equal(run1.previous_run_id, null);
    assert.equal(run1.result.expected_total, 28000);

    const run2 = decodeAuditRun(
      sampleRun({
        id: RUN_2_ID,
        run_number: 2,
        previous_run_id: RUN_1_ID,
      })
    );
    assert.equal(run2.run_number, 2);
    assert.equal(run2.previous_run_id, RUN_1_ID);
  });

  it('rejects broken chain invariants, bad SHA-256 hash, and unknown keys', () => {
    assert.throws(() => decodeAuditRun(sampleRun({ run_number: 1, previous_run_id: RUN_2_ID })));
    assert.throws(() => decodeAuditRun(sampleRun({ run_number: 2, previous_run_id: null })));
    assert.throws(() => decodeAuditRun(sampleRun({ input_snapshot_hash: 'not-a-sha256' })));
    assert.throws(() => decodeAuditRun(sampleRun({ unexpected_field: true })));
  });
});
