import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildDecisionPayload,
  decideBankMatchSuggestion,
  decodeSuggestionDecision,
  decodeSuggestionList,
} from '@/features/bank-match-suggestions/bank-match-suggestions-api';

const IMPORT_ID = '11111111-1111-4111-8111-111111111111';
const ACCOUNT_ID = '22222222-2222-4222-8222-222222222222';
const CARRIER_IMPORT_ID = '33333333-3333-4333-8333-333333333333';
const LINE_ID = '44444444-4444-4444-8444-444444444444';
const MATCH_ID = '55555555-5555-4555-8555-555555555555';
const USER_ID = '66666666-6666-4666-8666-666666666666';

describe('bank-match-suggestions-api', () => {
  it('enforces D11 decision payload rules: reason_code absent for CONFIRM, required for REJECT', () => {
    const confirm = buildDecisionPayload({
      transactionId: 'TXN-001',
      carrierAccountId: ACCOUNT_ID,
      batchRef: 'GHN-B01',
      decision: 'CONFIRM',
    });
    assert.equal('error' in confirm, false);
    if (!('error' in confirm)) {
      assert.equal('reason_code' in confirm, false);
    }

    const badConfirm = buildDecisionPayload({
      transactionId: 'TXN-001',
      carrierAccountId: ACCOUNT_ID,
      batchRef: 'GHN-B01',
      decision: 'CONFIRM',
      reasonCode: 'OTHER',
    });
    assert.equal('error' in badConfirm, true);

    const badReject = buildDecisionPayload({
      transactionId: 'TXN-001',
      carrierAccountId: ACCOUNT_ID,
      batchRef: 'GHN-B01',
      decision: 'REJECT',
    });
    assert.equal('error' in badReject, true);
  });

  it('decodes suggestion lists and CONFIRM/REJECT decisions strictly and rejects requires_confirmation=false', () => {
    const list = decodeSuggestionList({
      import_id: IMPORT_ID,
      requires_confirmation: true,
      eligible_line_count: 2,
      suggested_line_count: 1,
      lines_truncated: false,
      lines: [
        {
          row_number: 1,
          transaction_id: 'TXN-001',
          posted_at: '2026-12-05T08:00:00.000Z',
          amount_vnd: 1250000,
          counterparty_name_masked: 'C*** T*** G*** H*** N***',
          candidates_truncated: false,
          candidates: [
            {
              carrier_account_id: ACCOUNT_ID,
              carrier_code: 'GHN',
              carrier_statement_import_id: CARRIER_IMPORT_ID,
              batch_ref: 'GHN-B01',
              batch_date: '2026-12-04',
              days_after_batch: 1,
              counterparty: 'MATCH',
              confidence: 'HIGH',
            },
          ],
        },
      ],
    });
    assert.equal(list.lines.length, 1);

    assert.throws(() =>
      decodeSuggestionList({
        ...list,
        requires_confirmation: false,
      })
    );

    const confirmed = decodeSuggestionDecision({
      decision: 'CONFIRM',
      replayed: false,
      bank_line_id: LINE_ID,
      transaction_id: 'TXN-001',
      carrier_account_id: ACCOUNT_ID,
      carrier_statement_import_id: CARRIER_IMPORT_ID,
      batch_ref: 'GHN-B01',
      match_id: MATCH_ID,
      rejection_id: null,
      reason_code: null,
      decided_by: USER_ID,
      decided_at: '2026-12-06T01:55:00.000Z',
    });
    assert.equal(confirmed.match_id, MATCH_ID);
  });

  it('binds acknowledgements to the transaction, account, statement version, batch, decision and reason', async () => {
    const input = {
      transaction_id: 'TXN-001',
      carrier_account_id: ACCOUNT_ID,
      batch_ref: 'GHN-B01',
      decision: 'REJECT' as const,
      reason_code: 'WRONG_BATCH' as const,
    };
    const response = {
      ...input,
      replayed: false,
      bank_line_id: LINE_ID,
      carrier_statement_import_id: CARRIER_IMPORT_ID,
      match_id: null,
      rejection_id: MATCH_ID,
      decided_by: USER_ID,
      decided_at: '2026-12-06T01:55:00.000Z',
    };
    const fetch = globalThis.fetch;
    let data: unknown = response;
    try {
      globalThis.fetch = (async () =>
        Response.json({ data, meta: { correlation_id: 'bnk02-correlation' } })) as typeof fetch;
      assert.equal(
        (await decideBankMatchSuggestion('fixture', IMPORT_ID, input, CARRIER_IMPORT_ID)).ok,
        true
      );
      const mismatches = [
        { transaction_id: 'TXN-002' },
        { carrier_account_id: LINE_ID },
        { carrier_statement_import_id: LINE_ID },
        { batch_ref: 'GHN-B02' },
        { decision: 'CONFIRM', match_id: MATCH_ID, rejection_id: null, reason_code: null },
        { reason_code: 'OTHER' },
      ];
      for (const mismatch of mismatches) {
        data = { ...response, ...mismatch };
        assert.deepEqual(
          await decideBankMatchSuggestion('fixture', IMPORT_ID, input, CARRIER_IMPORT_ID),
          {
            ok: false,
            kind: 'unknown_outcome',
            code: null,
            correlationId: 'bnk02-correlation',
            retryable: false,
          },
          Object.keys(mismatch).join(', ')
        );
      }
    } finally {
      globalThis.fetch = fetch;
    }
  });
});
