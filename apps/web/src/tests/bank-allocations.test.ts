import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  bankAllocationErrorMessage,
  buildBankAllocationInput,
  buildReversalInput,
  decodeBankAllocationList,
} from '../features/bank-allocations/bank-allocations-api';

import { businessLabel, defaultAllocationAmount } from '../features/bank-allocations/picker-data';

const LINE_ID = '11111111-1111-4111-8111-111111111111';
const ACCOUNT_ID = '22222222-2222-4222-8222-222222222222';
const IMPORT_ID = '33333333-3333-4333-8333-333333333333';
const LINK_ID = '44444444-4444-4444-8444-444444444444';
const ACTOR_ID = '55555555-5555-4555-8555-555555555555';

describe('bank-allocations-api', () => {
  it('explains refusals without specification IDs or import states', () => {
    for (const kind of ['line-over-allocated', 'import-not-staged', 'line-not-eligible'] as const) {
      assert.doesNotMatch(bankAllocationErrorMessage(kind), /BR-BNK|BLOCKED|CREDIT|DEBIT|ERROR/);
    }
  });

  it('validates allocation and reversal inputs strictly', () => {
    assert.deepEqual(
      buildBankAllocationInput({
        bankLineId: LINE_ID,
        carrierAccountId: ACCOUNT_ID,
        batchRef: 'BATCH-2026-12',
        amountVnd: '600000',
      }),
      {
        input: {
          bank_line_id: LINE_ID,
          carrier_account_id: ACCOUNT_ID,
          batch_ref: 'BATCH-2026-12',
          amount_vnd: 600000,
        },
      }
    );
    assert.equal(
      'error' in
        buildBankAllocationInput({
          bankLineId: LINE_ID,
          carrierAccountId: ACCOUNT_ID,
          batchRef: 'BATCH-1',
          amountVnd: '1000.0',
        }),
      true
    );
    assert.equal('error' in buildReversalInput('WRONG_AMOUNT', '   '), true);
    assert.equal('error' in buildReversalInput('WRONG_AMOUNT', 'bad\u0007note'), true);
  });

  it('decodes over-allocated batch list and rejects inconsistent over_allocated flag', () => {
    const ok = decodeBankAllocationList({
      items: [
        {
          id: LINK_ID,
          bank_line_id: LINE_ID,
          carrier_account_id: ACCOUNT_ID,
          batch_ref: 'BATCH-1',
          carrier_statement_import_id: IMPORT_ID,
          amount_vnd: 500000,
          allocated_by: ACTOR_ID,
          created_at: '2026-12-05T10:00:00.000Z',
        },
      ],
      has_more: false,
      line: null,
      batch: {
        carrier_account_id: ACCOUNT_ID,
        batch_ref: 'BATCH-1',
        carrier_statement_import_id: IMPORT_ID,
        net_vnd: 450000,
        allocated_vnd: 500000,
        remaining_vnd: -50000,
        over_allocated: true,
      },
    });
    assert.equal(ok.batch?.over_allocated, true);

    assert.throws(() =>
      decodeBankAllocationList({
        items: [],
        has_more: false,
        line: null,
        batch: {
          carrier_account_id: ACCOUNT_ID,
          batch_ref: 'BATCH-1',
          carrier_statement_import_id: IMPORT_ID,
          net_vnd: 450000,
          allocated_vnd: 500000,
          remaining_vnd: -50000,
          over_allocated: false,
        },
      })
    );
  });

  it('keeps a late first version separate from settled amounts', () => {
    const pending = {
      items: [],
      has_more: false,
      line: null,
      batch: null,
      pending_statement_import_id: IMPORT_ID,
    };
    assert.deepEqual(decodeBankAllocationList(pending), pending);
    assert.throws(() => decodeBankAllocationList({ ...pending, has_more: true }));
    assert.throws(() =>
      decodeBankAllocationList({ ...pending, pending_statement_import_id: 'bad-id' })
    );
  });
});

it('only prefills a positive whole-VND amount within both available balances', () => {
  assert.equal(defaultAllocationAmount(600000, 750000), '600000');
  assert.equal(defaultAllocationAmount(700000, 400000), '400000');
  assert.equal(
    defaultAllocationAmount(Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER),
    String(Number.MAX_SAFE_INTEGER)
  );
  for (const unavailable of [null, 0, -10000, 1.5, NaN])
    assert.equal(defaultAllocationAmount(100, unavailable), '');
  assert.equal(businessLabel(`Đợt ${LINE_ID}`), 'Đợt Mã kỹ thuật');
});
