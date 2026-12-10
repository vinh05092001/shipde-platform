import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  decodeWaybillMatch,
  validateWaybillMatchQuery,
} from '@/features/secondary-waybill-match/secondary-waybill-match-api';

const ACCOUNT_ID = '11111111-1111-4111-8111-111111111111';
const SHIPMENT_ID = '22222222-2222-4222-8222-222222222222';
const ORDER_ID = '33333333-3333-4333-8333-333333333333';

describe('secondary-waybill-match-api', () => {
  it('validates carrier_account_id UUID, waybill, and optional source_order_id strictly', () => {
    assert.equal(
      validateWaybillMatchQuery({
        carrierAccountId: ACCOUNT_ID,
        waybill: 'GHN999',
        sourceOrderId: 'DH-2026-001',
      }),
      null
    );
    assert.equal(
      validateWaybillMatchQuery({ carrierAccountId: 'bad', waybill: 'GHN999', sourceOrderId: '' })
        ?.field,
      'carrierAccountId'
    );
    assert.equal(
      validateWaybillMatchQuery({ carrierAccountId: ACCOUNT_ID, waybill: '', sourceOrderId: '' })
        ?.field,
      'waybill'
    );
    assert.equal(
      validateWaybillMatchQuery({
        carrierAccountId: ACCOUNT_ID,
        waybill: 'GHN999',
        sourceOrderId: 'DH\t001',
      })?.field,
      'sourceOrderId'
    );
    assert.equal(
      validateWaybillMatchQuery({
        carrierAccountId: ACCOUNT_ID,
        waybill: 'GHN999',
        sourceOrderId: 'A'.repeat(129),
      })?.field,
      'sourceOrderId'
    );
  });

  it('decodes SECONDARY_EXACT match and rejects inconsistent status/reason/shipment combinations', () => {
    const matched = decodeWaybillMatch({
      carrier_account_id: ACCOUNT_ID,
      normalized_waybill: 'GHNNEW001',
      normalization_version: 1,
      source_order_id: 'DH-2026-001',
      rule: 'SECONDARY_EXACT',
      status: 'MATCHED',
      reason: null,
      shipment: {
        id: SHIPMENT_ID,
        order_id: ORDER_ID,
        order_code: 'DH-2026-001',
        carrier_code: 'GHN',
        tracking_code: 'GHNOLD001',
        current_status: 'DELIVERED',
      },
    });
    assert.equal(matched.rule, 'SECONDARY_EXACT');
    assert.equal(matched.shipment?.order_code, 'DH-2026-001');

    // AMBIGUOUS cannot carry a shipment
    assert.throws(() =>
      decodeWaybillMatch({
        ...matched,
        status: 'AMBIGUOUS',
        reason: 'AMBIGUOUS_CANDIDATES',
      })
    );

    // SECONDARY_EXACT cannot have null source_order_id
    assert.throws(() =>
      decodeWaybillMatch({
        carrier_account_id: ACCOUNT_ID,
        normalized_waybill: 'GHNNEW001',
        normalization_version: 1,
        source_order_id: null,
        rule: 'SECONDARY_EXACT',
        status: 'NO_MATCH',
        reason: 'NO_CANDIDATE',
        shipment: null,
      })
    );
  });
});
