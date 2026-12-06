import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildUnlinkInput,
  decodeBankExactMatchRun,
  decodeBankReferenceUnlink,
} from '@/features/bank-reference-matches/bank-reference-matches-api';

const UUID_1 = '11111111-1111-4111-8111-111111111111';
const UUID_2 = '22222222-2222-4222-8222-222222222222';
const UUID_3 = '33333333-3333-4333-8333-333333333333';

describe('bank-reference-matches-api', () => {
  it('validates unlink reason_code and NFC note strictly', () => {
    const ok = buildUnlinkInput('WRONG_BATCH', '  Sai ma dot doi soat  ');
    assert.equal(ok.ok, true);
    if (ok.ok) assert.equal(ok.value.note, 'Sai ma dot doi soat');

    assert.equal(buildUnlinkInput('INVALID', 'note').ok, false);
    assert.equal(buildUnlinkInput('WRONG_BATCH', '   ').ok, false);
    assert.equal(buildUnlinkInput('WRONG_BATCH', 'bad\tnote').ok, false);
  });

  it('decodes exact-match runs and unlink records strictly and enforces outcome/batch invariants', () => {
    const run = decodeBankExactMatchRun({
      import_id: UUID_1,
      match_kind: 'EXACT_REFERENCE',
      eligible_count: 2,
      matched_count: 1,
      already_matched_count: 0,
      unlinked_count: 0,
      ambiguous_count: 1,
      no_match_count: 0,
      outcomes: [
        {
          row_number: 1,
          transaction_id: 'FT001',
          outcome: 'MATCHED',
          batch: {
            carrier_account_id: UUID_2,
            carrier_statement_import_id: UUID_3,
            batch_ref: 'GHN-BATCH-01',
          },
        },
        {
          row_number: 2,
          transaction_id: 'FT002',
          outcome: 'AMBIGUOUS',
          batch: null,
        },
      ],
      outcomes_truncated: false,
    });
    assert.equal(run.matched_count, 1);

    // D11: ALREADY_MATCHED must never carry batch details
    assert.throws(() =>
      decodeBankExactMatchRun({
        ...run,
        matched_count: 0,
        already_matched_count: 1,
        outcomes: [
          {
            row_number: 1,
            transaction_id: 'FT001',
            outcome: 'ALREADY_MATCHED',
            batch: {
              carrier_account_id: UUID_2,
              carrier_statement_import_id: UUID_3,
              batch_ref: 'GHN-BATCH-01',
            },
          },
        ],
      })
    );

    const unlink = decodeBankReferenceUnlink({
      match_id: UUID_1,
      bank_line_id: UUID_2,
      transaction_id: 'FT001',
      carrier_account_id: UUID_2,
      carrier_statement_import_id: UUID_3,
      batch_ref: 'GHN-BATCH-01',
      match_kind: 'EXACT_REFERENCE',
      matched_by: UUID_1,
      matched_at: '2026-12-06T01:00:00.000Z',
      unlinked_by: UUID_3,
      unlinked_at: '2026-12-06T01:10:00.000Z',
      reason_code: 'WRONG_BATCH',
      note: 'Nhầm đợt',
    });
    assert.equal(unlink.reason_code, 'WRONG_BATCH');
  });
});
