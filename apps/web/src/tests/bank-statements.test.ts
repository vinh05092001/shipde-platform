import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { bankIssueLabel, bankLineLabels, bankStatusLabels } from '@/lib/labels/bank-statements';
import {
  decodeBankImport,
  decodeBankLine,
  decodeBankPromotion,
  encodeUtf8ToBase64,
  validateBankFileName,
  validateIssueCodeFilter,
} from '@/features/bank-statements/bank-statements-api';

const SHA = 'a'.repeat(64);
const UUID_1 = '11111111-1111-4111-8111-111111111111';
const UUID_2 = '22222222-2222-4222-8222-222222222222';

describe('bank-statements-api', () => {
  it('labels bank statement states and issues, exposing only code-shaped unknowns', () => {
    assert.deepEqual(Object.values(bankStatusLabels), ['Đã kiểm tra', 'Bị chặn']);
    assert.deepEqual(Object.values(bankLineLabels), [
      'Hợp lệ',
      'Cảnh báo',
      'Có lỗi',
      'Tiền vào',
      'Tiền ra',
      'Lỗi chặn',
    ]);
    assert.equal(bankIssueLabel('field', 'transaction_id').text, 'Mã giao dịch');
    assert.equal(bankIssueLabel('code', 'DUPLICATE_TRANSACTION').text, 'Giao dịch trùng');
    assert.deepEqual(bankIssueLabel('code', 'NEW_ISSUE'), { text: 'NEW_ISSUE', muted: true });
    assert.deepEqual(bankIssueLabel('code', 'unexpected server prose'), {
      text: 'Vấn đề khác',
      muted: true,
    });
    assert.deepEqual(bankIssueLabel('field', 'constructor'), { text: 'constructor', muted: true });
  });

  it('rejects a missing or whitespace-only statement file name', () => {
    for (const name of ['', '   ']) {
      assert.equal(
        validateBankFileName(name),
        'Tên tệp sao kê phải có đuôi .csv và dài tối thiểu 5 ký tự.'
      );
    }
  });

  it('validates file names, issue code filter, and UTF-8 base64 encoding', () => {
    assert.equal(validateBankFileName('vcb-2026-12.csv'), null);
    assert.notEqual(validateBankFileName('.csv'), null);
    assert.notEqual(validateBankFileName('../bank.csv'), null);
    assert.notEqual(validateBankFileName('bad\tname.csv'), null);

    assert.equal(validateIssueCodeFilter(''), null);
    assert.equal(validateIssueCodeFilter('DUPLICATE_TRANSACTION'), null);
    assert.notEqual(validateIssueCodeFilter('bad-code'), null);

    assert.equal(encodeUtf8ToBase64('a,b\n1,2'), 'YSxiCjEsMg==');
  });

  it('decodes staged import, lines, and promotion strictly while enforcing privacy invariants', () => {
    const imp = decodeBankImport({
      id: UUID_1,
      revision: 1,
      status: 'STAGED',
      file_name: 'vcb-2026-12.csv',
      file_size_bytes: 256,
      file_sha256: SHA,
      mapping_version: 1,
      normalization_version: 1,
      line_count: 2,
      error_line_count: 0,
      warning_line_count: 0,
      duplicate_line_count: 0,
      candidate_line_count: 1,
      issues: [],
      issues_truncated: false,
      created_by: UUID_2,
      created_at: '2026-12-06T01:00:00.000Z',
    });
    assert.equal(imp.status, 'STAGED');

    assert.throws(() =>
      decodeBankImport({
        ...imp,
        unexpected_field: true,
      })
    );

    const creditLine = decodeBankLine({
      row_number: 1,
      status: 'VALID',
      transaction_id: 'FT001',
      posted_at: '2026-12-06T01:00:00.000Z',
      amount_vnd: 1500000,
      direction: 'CREDIT',
      transfer_reference: 'GHN-BATCH-01',
      counterparty_name_masked: 'G*** H*** N***',
      is_duplicate: false,
      raw_sha256: SHA,
      canonical_sha256: SHA,
      raw_payload: { transaction_id: 'FT001', counterparty_name: 'G*** H*** N***' },
      issues: [],
    });
    assert.equal(creditLine.counterparty_name_masked, 'G*** H*** N***');

    // Privacy invariant D6: DEBIT lines must never carry a masked counterparty
    assert.throws(() =>
      decodeBankLine({
        ...creditLine,
        direction: 'DEBIT',
        counterparty_name_masked: 'A***',
      })
    );

    const promo = decodeBankPromotion({
      import_id: UUID_1,
      revision: 1,
      raw_source_file_id: null,
      transaction_count: 2,
      credit_transaction_count: 1,
      debit_transaction_count: 1,
      duplicate_line_count: 0,
      promoted_by: UUID_2,
      promoted_at: '2026-12-06T01:05:00.000Z',
    });
    assert.equal(promo.transaction_count, 2);
  });
});
