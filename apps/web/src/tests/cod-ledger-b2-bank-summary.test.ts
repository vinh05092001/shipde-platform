import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { decodeLedgerA2, validateLedgerPeriod } from '../features/cod-ledger/cod-ledger-api';

const SHIP_1 = '11111111-1111-4111-8111-111111111111';
const STMT_1 = '22222222-2222-4222-8222-222222222222';
const IMP_1 = '33333333-3333-4333-8333-333333333333';

function sampleA2Body() {
  return {
    data: [
      {
        shipment_id: SHIP_1,
        tracking_code: 'GHN000001',
        order_code: 'DH-1',
        carrier_code: 'GHN',
        delivered_at: '2026-12-04T08:00:00.000Z',
        expected_cod_vnd: 250000,
        carrier_reported_cod_vnd: 250000,
        difference_vnd: 0,
        statement_count: 1,
        statement_reports: [{ statement_id: STMT_1, carrier_reported_cod_vnd: 250000 }],
        state: 'MATCHED',
      },
    ],
    bank_legs: [
      {
        shipment_id: SHIP_1,
        bank_status: 'RECEIVED',
        bank_received_cod_vnd: 250000,
        bank_batch: {
          batch_ref: 'GHN-B01',
          carrier_statement_import_id: IMP_1,
          net_vnd: 230000,
          allocated_vnd: 230000,
        },
      },
    ],
    summary: {
      from: '2026-12-01',
      to: '2026-12-06',
      states: [
        {
          state: 'AWAITING_CARRIER_REPORT',
          totals: {
            shipment_count: 0,
            expected_cod_vnd: 0,
            carrier_reported_cod_vnd: null,
            bank_received_count: 0,
            bank_received_cod_vnd: 0,
          },
        },
        {
          state: 'MATCHED',
          totals: {
            shipment_count: 1,
            expected_cod_vnd: 250000,
            carrier_reported_cod_vnd: 250000,
            bank_received_count: 1,
            bank_received_cod_vnd: 250000,
          },
        },
        {
          state: 'SHORT',
          totals: {
            shipment_count: 0,
            expected_cod_vnd: 0,
            carrier_reported_cod_vnd: 0,
            bank_received_count: 0,
            bank_received_cod_vnd: 0,
          },
        },
        {
          state: 'OVER',
          totals: {
            shipment_count: 0,
            expected_cod_vnd: 0,
            carrier_reported_cod_vnd: 0,
            bank_received_count: 0,
            bank_received_cod_vnd: 0,
          },
        },
        {
          state: 'MULTIPLE_STATEMENTS',
          totals: {
            shipment_count: 0,
            expected_cod_vnd: 0,
            carrier_reported_cod_vnd: null,
            bank_received_count: 0,
            bank_received_cod_vnd: 0,
          },
        },
      ],
      total: {
        shipment_count: 1,
        expected_cod_vnd: 250000,
        carrier_reported_cod_vnd: 250000,
        bank_received_count: 1,
        bank_received_cod_vnd: 250000,
      },
    },
    meta: { correlation_id: 'corr-a2-1', page: 1, page_size: 50 },
  };
}

describe('FEAT-COD-01 Slice B2 bank_legs, period validation, and summary decoding', () => {
  it('enforces D18 delivery window rules (both-or-neither, calendar date, to >= from, <= 92 days)', () => {
    assert.deepEqual(validateLedgerPeriod('', ''), { ok: true, period: null });
    assert.deepEqual(validateLedgerPeriod('2026-12-01', '2026-12-06'), {
      ok: true,
      period: { from: '2026-12-01', to: '2026-12-06' },
    });
    assert.equal(validateLedgerPeriod('2026-12-01', '').ok, false);
    assert.equal(validateLedgerPeriod('2026-12-06', '2026-12-01').ok, false);
    assert.equal(validateLedgerPeriod('2026-01-01', '2026-06-01').ok, false);
    assert.equal(validateLedgerPeriod('2026-02-30', '2026-03-01').ok, false);
  });

  it('decodes Slice A2 bank_legs and summary strictly and rejects inconsistent bank leg states', () => {
    const decoded = decodeLedgerA2(sampleA2Body(), 1);
    assert.ok(decoded);
    assert.equal(decoded.bankLegs?.get(SHIP_1)?.bank_status, 'RECEIVED');
    assert.equal(decoded.summary?.total.bank_received_cod_vnd, 250000);

    // PARTIALLY_RECEIVED must never carry a prorated bank_received_cod_vnd (BR-BNK-04).
    const prorated = sampleA2Body();
    prorated.bank_legs[0].bank_status = 'PARTIALLY_RECEIVED';
    assert.equal(decodeLedgerA2(prorated, 1), null);

    // Legacy Slice B response without bank_legs / summary still decodes cleanly.
    const legacy = { data: sampleA2Body().data, meta: sampleA2Body().meta };
    const decodedLegacy = decodeLedgerA2(legacy, 1);
    assert.ok(decodedLegacy);
    assert.equal(decodedLegacy.bankLegs, null);
    assert.equal(decodedLegacy.summary, null);
  });

  it('keeps the pending revision separate from the bank leg and summary', () => {
    const body = sampleA2Body();
    const batch = body.bank_legs[0].bank_batch;
    Object.assign(batch, { pending_statement_import_id: STMT_1 });
    const decoded = decodeLedgerA2(body, 1);
    assert.equal(decoded?.bankLegs?.get(SHIP_1)?.bank_batch?.pending_statement_import_id, STMT_1);
    assert.equal(decoded?.summary?.total.bank_received_cod_vnd, 250000);
    Object.assign(batch, { pending_statement_import_id: 'bad-id' });
    assert.equal(decodeLedgerA2(body, 1), null);
  });
});
