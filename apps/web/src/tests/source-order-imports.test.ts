import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  decodeSourceOrderProfile,
  decodeSourceOrderRevision,
  profileSourceOrderImport,
  TEMPLATE_FIELDS,
  validateSourceOrderCsv,
  validateSourceOrderFileName,
} from '@/features/source-order-imports/source-order-imports-api';
import { sourceOrderFieldLabel } from '@/lib/labels/source-order-imports';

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
  it('labels every template field and whole-row issues, leaving unknown codes for muted display', () => {
    for (const field of TEMPLATE_FIELDS) {
      assert.ok(sourceOrderFieldLabel(field));
      assert.notEqual(sourceOrderFieldLabel(field), field);
    }
    assert.equal(sourceOrderFieldLabel('expected_cod_vnd'), 'Tiền thu hộ dự kiến (đ)');
    assert.equal(sourceOrderFieldLabel('row'), 'Cả dòng');
    assert.equal(sourceOrderFieldLabel('future_field'), undefined);
    assert.equal(sourceOrderFieldLabel('constructor'), undefined);
  });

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

  it('surfaces the file-level reason of a 400 (e.g. MISSING_COLUMN) as the failure code', async () => {
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          error: {
            code: 'VALIDATION_ERROR',
            message: 'x',
            retryable: false,
            fields: [{ field: 'content', code: 'MISSING_COLUMN', message: 'x' }],
          },
          meta: { correlation_id: 'cid-1' },
        }),
        { status: 400, headers: { 'content-type': 'application/json' } }
      )) as unknown as typeof fetch;
    try {
      const res = await profileSourceOrderImport('t', 'a,b');
      assert.equal(res.ok, false);
      if (!res.ok && res.kind === 'validation') assert.equal(res.code, 'MISSING_COLUMN');
      else assert.fail('expected a validation failure');
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});
