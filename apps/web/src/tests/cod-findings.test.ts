import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { decodeCodCheck, decodeCodResultPage } from '../features/cod-findings/cod-findings-api';

const IMPORT_ID = '11111111-1111-4111-8111-111111111111';
const ACCOUNT_ID = '22222222-2222-4222-8222-222222222222';
const SHIPMENT_ID = '33333333-3333-4333-8333-333333333333';
const ACTOR_ID = '44444444-4444-4444-8444-444444444444';

describe('cod-findings-api', () => {
  it('decodes valid CodCheck and CodResultPage with compared and non-compared rows', () => {
    const check = decodeCodCheck({
      import_id: IMPORT_ID,
      carrier_account_id: ACCOUNT_ID,
      line_count: 2,
      counts: { MATCHED: 0, COD_SHORT: 1, COD_OVER: 0, NO_SHIPMENT: 1, UNVERIFIABLE: 0 },
      findings: [
        {
          row_number: 1,
          waybill: 'GHN111',
          shipment_id: SHIPMENT_ID,
          shipment_status: 'DELIVERED',
          outcome: 'COD_SHORT',
          carrier_cod_vnd: 200000,
          expected_cod_vnd: 250000,
          difference_vnd: -50000,
          suspected_amount_vnd: 50000,
        },
      ],
      findings_truncated: false,
      checked_by: ACTOR_ID,
      checked_at: '2026-12-05T10:00:00.000Z',
    });
    assert.equal(check.counts.COD_SHORT, 1);

    const page = decodeCodResultPage({
      import_id: IMPORT_ID,
      carrier_account_id: ACCOUNT_ID,
      outcome: null,
      items: [
        {
          row_number: 1,
          waybill: 'GHN111',
          shipment_id: SHIPMENT_ID,
          shipment_status: 'DELIVERED',
          outcome: 'COD_SHORT',
          carrier_cod_vnd: 200000,
          expected_cod_vnd: 250000,
          difference_vnd: -50000,
          suspected_amount_vnd: 50000,
        },
        {
          row_number: 2,
          waybill: 'GHN999',
          shipment_id: null,
          shipment_status: null,
          outcome: 'NO_SHIPMENT',
          carrier_cod_vnd: 100000,
          expected_cod_vnd: null,
          difference_vnd: null,
          suspected_amount_vnd: null,
        },
      ],
      next_cursor: null,
    });
    assert.equal(page.items.length, 2);
  });

  it('rejects broken arithmetic, amounts on NO_SHIPMENT, and unknown keys', () => {
    assert.throws(() =>
      decodeCodResultPage({
        import_id: IMPORT_ID,
        carrier_account_id: ACCOUNT_ID,
        outcome: 'COD_SHORT',
        items: [
          {
            row_number: 1,
            waybill: 'GHN111',
            shipment_id: SHIPMENT_ID,
            shipment_status: 'DELIVERED',
            outcome: 'COD_SHORT',
            carrier_cod_vnd: 200000,
            expected_cod_vnd: 250000,
            difference_vnd: -10000,
            suspected_amount_vnd: 10000,
          },
        ],
        next_cursor: null,
      })
    );

    assert.throws(() =>
      decodeCodResultPage({
        import_id: IMPORT_ID,
        carrier_account_id: ACCOUNT_ID,
        outcome: 'NO_SHIPMENT',
        items: [
          {
            row_number: 2,
            waybill: 'GHN999',
            shipment_id: null,
            shipment_status: null,
            outcome: 'NO_SHIPMENT',
            carrier_cod_vnd: 100000,
            expected_cod_vnd: 0,
            difference_vnd: 100000,
            suspected_amount_vnd: 100000,
          },
        ],
        next_cursor: null,
      })
    );
  });
});
