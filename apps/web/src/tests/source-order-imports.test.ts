import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  decodeSourceOrderProfile,
  decodeSourceOrderRevision,
  validateSourceOrderCsv,
  validateSourceOrderFileName,
} from '@/features/source-order-imports/source-order-imports-api';

const SHA = 'b'.repeat(64);
const UUID_1 = '11111111-1111-4111-8111-111111111111';
const UUID_2 = '22222222-2222-4222-8222-222222222222';

const VALID_PROFILE = {
  file_sha256: SHA,
  file_bytes: 180,
  template_version: 1,
  blocked: false,
  row_count: 2,
  valid_row_count: 1,
  warning_row_count: 1,
  error_row_count: 0,
  expected_cod_total_vnd: 550000,
  fields: [
    { field: 'source_order_id', column_present: true, filled: 2, missing: 0, invalid: 0 },
    { field: 'expected_cod_vnd', column_present: true, filled: 2, missing: 0, invalid: 0 },
  ],
  issue_count: 1,
  issues: [{ row: 2, field: 'delivered_on', code: 'DATA_INCOMPLETE', severity: 'WARNING' }],
  issues_truncated: false,
};

describe('source-order-imports-api', () => {
  it('validates CSV filename and rejects empty or NUL-containing CSV payloads', () => {
    assert.equal(validateSourceOrderFileName('orders-2026-12.csv'), null);
    assert.notEqual(validateSourceOrderFileName('.csv'), null);
    assert.notEqual(validateSourceOrderFileName('../orders.csv'), null);
    assert.notEqual(validateSourceOrderFileName('bad\torders.csv'), null);

    assert.equal(validateSourceOrderCsv('source_order_id,expected_cod_vnd\nA,100'), null);
    assert.notEqual(validateSourceOrderCsv('   '), null);
    assert.notEqual(validateSourceOrderCsv('A,100\0'), null);
  });

  it('decodes profile and revision strictly and rejects inconsistent blocked/status flags', () => {
    const profile = decodeSourceOrderProfile(VALID_PROFILE);
    assert.equal(profile.expected_cod_total_vnd, 550000);

    assert.throws(() =>
      decodeSourceOrderProfile({
        ...VALID_PROFILE,
        blocked: true,
      })
    );

    const rev = decodeSourceOrderRevision({
      id: UUID_1,
      revision: 1,
      status: 'STAGED',
      file_name: 'orders-2026-12.csv',
      file_size_bytes: 180,
      file_sha256: SHA,
      mapping_version: 1,
      normalization_version: 1,
      row_count: 2,
      valid_row_count: 1,
      warning_row_count: 1,
      error_row_count: 0,
      expected_cod_total_vnd: 550000,
      profile: VALID_PROFILE,
      created_by: UUID_2,
      created_at: '2026-12-06T02:30:00.000Z',
    });
    assert.equal(rev.status, 'STAGED');

    assert.throws(() =>
      decodeSourceOrderRevision({
        ...rev,
        status: 'BLOCKED',
      })
    );
  });
});
