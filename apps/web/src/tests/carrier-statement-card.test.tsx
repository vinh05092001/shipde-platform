import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { CarrierStatementImport } from '@shipde/contracts';
import { UploadFailurePanel } from '@/features/carrier-statements/CarrierStatementCard';
import { StatementResult } from '@/features/carrier-statements/StatementResult';
import { decodeStatementImport } from '@/features/carrier-statements/statement-upload-api';

// FEAT-IMP-04 Slice B1: the A1 answer as the SCR-IMPORT-01 card (D32) and its failure panel (D33).
const ACCOUNT = '11111111-1111-4111-8111-111111111111';
function importFixture(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: '22222222-2222-4222-8222-222222222222',
    carrier_account_id: ACCOUNT,
    revision: 3,
    status: 'BLOCKED',
    file_name: 'statement.csv',
    file_size_bytes: 512,
    file_sha256: 'a'.repeat(64),
    mapping_version: 1,
    normalization_version: 1,
    line_count: 4,
    error_line_count: 1,
    warning_line_count: 1,
    batches: [
      {
        batch_ref: 'LOT-1',
        line_count: 3,
        cod_total_vnd: 1500000,
        fee_total_vnd: 45000,
        declared_cod_total_vnd: 1500000,
        declared_fee_total_vnd: 45000,
        control_status: 'MATCHED',
      },
      {
        batch_ref: 'LOT-2',
        line_count: 1,
        cod_total_vnd: 0,
        fee_total_vnd: 0,
        declared_cod_total_vnd: null,
        declared_fee_total_vnd: 20000,
        control_status: 'UNVERIFIABLE',
      },
    ],
    issues: [
      { row_number: 2, field: 'charged_weight_g', code: 'DATA_INCOMPLETE', severity: 'WARNING' },
      { row_number: 4, field: 'cod_vnd', code: 'INVALID_AMOUNT', severity: 'BLOCKING' },
    ],
    issues_truncated: true,
    created_by: '33333333-3333-4333-8333-333333333333',
    created_at: '2026-12-04T08:00:00.000Z',
    ...over,
  };
}

test('AC-IMP-04-18: a contract answer decodes and every off-contract shape is refused', () => {
  assert.ok(decodeStatementImport(importFixture()));
  const batch = (importFixture().batches as Record<string, unknown>[])[0];
  const issue = (importFixture().issues as Record<string, unknown>[])[0];
  const bad: Record<string, unknown>[] = [
    { extra: 1 },
    { status: 'PROMOTED' },
    { file_sha256: 'A'.repeat(64) },
    { revision: 0 },
    { line_count: 2 ** 53 },
    { file_size_bytes: 1.5 },
    { error_line_count: 3, warning_line_count: 2 },
    { created_at: '2026-02-30T08:00:00Z' },
    { created_by: 'someone' },
    { issues_truncated: 'yes' },
    { batches: [null] },
    { batches: [{ ...batch, control_status: 'OK' }] },
    { batches: [{ ...batch, cod_total_vnd: -1 }] },
    { batches: [{ ...batch, batch_ref: '' }] },
    { batches: [{ ...batch, note: 'x' }] },
    { issues: [{ ...issue, severity: 'INFO' }] },
    { issues: [{ ...issue, value: '1,5' }] },
  ];
  for (const over of bad)
    assert.equal(decodeStatementImport(importFixture(over)), null, JSON.stringify(over));
  const { batches: _omit, ...missing } = importFixture();
  assert.equal(decodeStatementImport(missing), null);
});

test('AC-IMP-04-18: the card shows status, hash, counts, control totals and issues without values', () => {
  const data = decodeStatementImport(importFixture()) as CarrierStatementImport;
  const html = renderToStaticMarkup(
    <StatementResult data={data} duplicate={false} correlationId="corr-1" />
  );
  assert.match(html, /Bảng kê bản 3/);
  assert.match(html, /Bị chặn/);
  assert.match(html, /Không dữ liệu nào trong tệp được dùng/);
  assert.ok(html.includes('a'.repeat(64)));
  assert.match(html, /data-testid="count-lines">4</);
  assert.match(html, /data-testid="count-errors">1</);
  assert.match(html, /data-testid="count-warnings">1</);
  assert.equal(html.match(/data-testid="statement-batch"/g)?.length, 2);
  assert.match(html, /LOT-2/);
  assert.match(html, /Không khai/);
  assert.match(html, /Không kiểm được/);
  assert.equal(html.match(/data-testid="statement-issue"/g)?.length, 2);
  assert.match(html, /Số tiền không phải số nguyên VND hợp lệ/);
  assert.match(html, /Chặn/);
  assert.match(html, /statement-issues-truncated/);
  assert.match(html, /corr-1/);
  assert.doesNotMatch(html, /statement-duplicate/);
  assert.doesNotMatch(html, /statement\.csv/, 'the file name is not echoed back as server text');

  const staged = decodeStatementImport(
    importFixture({
      status: 'STAGED',
      error_line_count: 0,
      warning_line_count: 0,
      issues: [],
      issues_truncated: false,
    })
  ) as CarrierStatementImport;
  const clean = renderToStaticMarkup(
    <StatementResult data={staged} duplicate={false} correlationId={null} />
  );
  assert.match(clean, /Đã kiểm tra, hợp lệ/);
  assert.match(clean, /chưa được đưa vào dữ liệu đối soát/);
  assert.match(clean, /Không có vấn đề nào/);
  assert.doesNotMatch(clean, /statement-issues-truncated/);
});

test('AC-IMP-04-19: the same file again is shown as already imported, no new revision', () => {
  const data = decodeStatementImport(importFixture()) as CarrierStatementImport;
  const html = renderToStaticMarkup(<StatementResult data={data} duplicate correlationId={null} />);
  assert.match(html, /data-testid="statement-duplicate"/);
  assert.match(html, /đã được nhập trước đó/);
  assert.match(html, /bản 3/);
});

test('AC-IMP-04-20: each failure kind has its fixed panel; only unknown offers a retry', () => {
  const render = (
    kind: 'session' | 'forbidden' | 'invalid' | 'too-large' | 'unknown',
    fields: string[] = []
  ) =>
    renderToStaticMarkup(
      <UploadFailurePanel
        failure={{ ok: false, kind, fields, correlationId: 'corr-9' }}
        onRetry={() => {}}
        onSignIn={() => {}}
      />
    );
  const session = render('session');
  assert.match(session, /Phiên đăng nhập đã hết hạn/);
  assert.match(session, /Đăng nhập lại/);
  assert.doesNotMatch(session, /Thử lại/);
  assert.match(render('forbidden'), /reconciliation:import_settlement_bank/);
  assert.match(render('too-large'), /Tệp quá lớn/);
  const unknown = render('unknown');
  assert.match(unknown, /Thử lại cùng tệp/);
  assert.match(unknown, /corr-9/);
  const invalid = render('invalid', ['carrier_account_id:NOT_FOUND', 'content:MISSING_COLUMN']);
  assert.match(invalid, /Không tìm thấy tài khoản hãng này/);
  assert.match(invalid, /thiếu cột bắt buộc/);
  assert.doesNotMatch(invalid, /Thử lại/);
  assert.match(render('invalid', ['body:SOMETHING_NEW']), /Yêu cầu không hợp lệ/);
});
