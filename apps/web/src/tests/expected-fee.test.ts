import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { decodeShipmentExpectedFee } from '@/features/expected-fee/expected-fee-api';

const SHIPMENT_ID = '11111111-1111-4111-8111-111111111111';
const RATE_VERSION_ID = '22222222-2222-4222-8222-222222222222';
const RATE_CARD_ID = '33333333-3333-4333-8333-333333333333';

describe('expected-fee-api', () => {
  it('decodes an authoritative approved-version result with BASE_FREIGHT and VAT', () => {
    const fee = decodeShipmentExpectedFee({
      shipment_id: SHIPMENT_ID,
      carrier_code: 'GHN',
      tracking_code: 'GHN123456',
      status: 'CALCULATED',
      reasons: [],
      authoritative: true,
      rate_card: null,
      route_type: 'INTRA_PROVINCE',
      weight: {
        basis: 'CARRIER_CHARGED',
        chargeable_g: 1500,
        carrier_charged_g: 1500,
        declared_g: 1000,
        volumetric_g: 800,
      },
      components: [
        {
          code: 'BASE_FREIGHT',
          amount: 25000,
          price_vnd: 25000,
          rounded_g: 1500,
          bracket: { up_to_g: 1000, fee_vnd: 20000 },
          extra_steps: { step_g: 500, fee_vnd: 5000, count: 1 },
        },
        {
          code: 'VAT',
          amount: 2500,
          vat_rate_bps: 1000,
          prices_include_vat: false,
          vat_rounding: 'HALF_UP',
        },
      ],
      uncovered_components: ['SURCHARGE', 'COD_FEE'],
      expected_total: 27500,
      rate_version_status: 'APPLIED',
      rate_version: {
        id: RATE_VERSION_ID,
        version: 3,
        service_code: 'STD',
        effective_from: '2026-01-01',
        effective_to: null,
        zone: 'INTRA_PROVINCE',
      },
    });
    assert.equal(fee.authoritative, true);
    assert.equal(fee.expected_total, 27500);
    assert.equal(fee.components.length, 2);
  });

  it('rejects authoritative flag on foundation rate cards or non-calculated results', () => {
    assert.throws(() =>
      decodeShipmentExpectedFee({
        shipment_id: SHIPMENT_ID,
        carrier_code: 'GHN',
        tracking_code: 'GHN123456',
        status: 'CALCULATED',
        reasons: [],
        authoritative: true,
        rate_card: {
          id: RATE_CARD_ID,
          version: 1,
          effective_from: '2026-01-01',
          effective_to: null,
          volumetric_divisor: 5000,
        },
        route_type: 'INTRA_PROVINCE',
        weight: {
          basis: 'SHOP_DECLARED',
          chargeable_g: 500,
          carrier_charged_g: null,
          declared_g: 500,
          volumetric_g: null,
        },
        components: [],
        uncovered_components: ['VAT'],
        expected_total: 20000,
      })
    );

    const incomplete = decodeShipmentExpectedFee({
      shipment_id: SHIPMENT_ID,
      carrier_code: 'GHN',
      tracking_code: 'GHN123456',
      status: 'DATA_INCOMPLETE',
      reasons: ['ZONE_UNRESOLVED'],
      authoritative: false,
      rate_card: null,
      route_type: 'INTER_PROVINCE',
      weight: {
        basis: 'SHOP_DECLARED',
        chargeable_g: 500,
        carrier_charged_g: null,
        declared_g: 500,
        volumetric_g: null,
      },
      components: [],
      uncovered_components: ['SURCHARGE'],
      expected_total: null,
      rate_version_status: 'APPLIED',
      rate_version: {
        id: RATE_VERSION_ID,
        version: 3,
        service_code: 'STD',
        effective_from: '2026-01-01',
        effective_to: null,
        zone: null,
      },
    });
    assert.equal(incomplete.status, 'DATA_INCOMPLETE');
  });

  it('decodes a non-authoritative foundation rate card fallback result', () => {
    const fallback = decodeShipmentExpectedFee({
      shipment_id: SHIPMENT_ID,
      carrier_code: 'GHN',
      tracking_code: 'GHN123456',
      status: 'CALCULATED',
      reasons: [],
      authoritative: false,
      rate_card: {
        id: RATE_CARD_ID,
        version: 2,
        effective_from: '2026-01-01',
        effective_to: '2026-12-31',
        volumetric_divisor: 5000,
      },
      route_type: 'INTER_PROVINCE',
      weight: {
        basis: 'VOLUMETRIC',
        chargeable_g: 2000,
        carrier_charged_g: null,
        declared_g: 1200,
        volumetric_g: 2000,
      },
      components: [
        {
          code: 'BASE_FREIGHT',
          amount: 32000,
          tier: {
            weight_from_g: 1000,
            weight_to_g: 2000,
            base_fee: 27000,
            step_fee: 5000,
            step_weight_g: 1000,
            steps: 1,
          },
        },
      ],
      uncovered_components: ['SURCHARGE', 'COD_FEE', 'VAT'],
      expected_total: 32000,
      rate_version_status: 'UNCOVERED',
      rate_version: null,
    });
    assert.equal(fallback.authoritative, false);
    assert.equal(fallback.expected_total, 32000);
    assert.equal(fallback.rate_version_status, 'UNCOVERED');
  });

  it('fails closed on synthetic or contradictory payloads', () => {
    const validApproved = {
      shipment_id: SHIPMENT_ID,
      carrier_code: 'GHN',
      tracking_code: 'GHN123456',
      status: 'CALCULATED',
      reasons: [],
      authoritative: true,
      rate_card: null,
      route_type: 'INTRA_PROVINCE',
      weight: {
        basis: 'CARRIER_CHARGED',
        chargeable_g: 1500,
        carrier_charged_g: 1500,
        declared_g: 1000,
        volumetric_g: 800,
      },
      components: [
        {
          code: 'BASE_FREIGHT',
          amount: 25000,
          price_vnd: 25000,
          rounded_g: 1500,
          bracket: { up_to_g: 1000, fee_vnd: 20000 },
          extra_steps: { step_g: 500, fee_vnd: 5000, count: 1 },
        },
        {
          code: 'VAT',
          amount: 2500,
          vat_rate_bps: 1000,
          prices_include_vat: false,
          vat_rounding: 'HALF_UP',
        },
      ],
      uncovered_components: ['SURCHARGE'],
      expected_total: 27500,
      rate_version_status: 'APPLIED',
      rate_version: {
        id: RATE_VERSION_ID,
        version: 3,
        service_code: 'STD',
        effective_from: '2026-01-01',
        effective_to: null,
        zone: 'INTRA_PROVINCE',
      },
    };

    // authoritative without APPLIED status
    assert.throws(() =>
      decodeShipmentExpectedFee({ ...validApproved, rate_version_status: undefined })
    );
    // authoritative with null zone
    assert.throws(() =>
      decodeShipmentExpectedFee({
        ...validApproved,
        rate_version: { ...validApproved.rate_version, zone: null },
      })
    );
    // authoritative with card-tier component instead of approved bracket + VAT
    assert.throws(() =>
      decodeShipmentExpectedFee({
        ...validApproved,
        expected_total: 25000,
        components: [
          {
            code: 'BASE_FREIGHT',
            amount: 25000,
            tier: {
              weight_from_g: 0,
              weight_to_g: 1500,
              base_fee: 25000,
              step_fee: 0,
              step_weight_g: 0,
              steps: 0,
            },
          },
        ],
      })
    );
    // CALCULATED with mismatched expected_total sum
    assert.throws(() => decodeShipmentExpectedFee({ ...validApproved, expected_total: 99999 }));
    // CALCULATED with empty components
    assert.throws(() =>
      decodeShipmentExpectedFee({ ...validApproved, authoritative: false, components: [] })
    );
    // Non-CALCULATED carrying components (D8)
    assert.throws(() =>
      decodeShipmentExpectedFee({
        ...validApproved,
        status: 'DATA_INCOMPLETE',
        reasons: ['ZONE_UNRESOLVED'],
        authoritative: false,
        expected_total: null,
      })
    );
    // Mixed rate_version and rate_card (D10)
    assert.throws(() =>
      decodeShipmentExpectedFee({
        ...validApproved,
        authoritative: false,
        rate_card: {
          id: RATE_CARD_ID,
          version: 1,
          effective_from: '2026-01-01',
          effective_to: null,
          volumetric_divisor: 5000,
        },
      })
    );
    // Non-APPLIED status with non-null rate_version
    assert.throws(() =>
      decodeShipmentExpectedFee({
        ...validApproved,
        authoritative: false,
        rate_version_status: 'UNCOVERED',
      })
    );
  });
});
