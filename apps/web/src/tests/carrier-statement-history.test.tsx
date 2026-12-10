import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { CarrierStatementImportSummary } from '@shipde/contracts';
import { ReadFailurePanel } from '@/features/carrier-statements/ReadFailurePanel';
import { ImportHistoryTable } from '@/features/carrier-statements/StatementHistory';
import type { ReadFailure } from '@/features/carrier-statements/statement-reads-api';

// FEAT-IMP-04 Slice B2: the revision list (D35) and the read failure panel (D37).
const summary = (revision: number, status: 'STAGED' | 'BLOCKED') =>
  ({
    id: `22222222-2222-4222-8222-22222222222${revision}`,
    carrier_account_id: '11111111-1111-4111-8111-111111111111',
    revision,
    status,
    file_name: `<b>rev${revision}</b>.csv`,
    file_size_bytes: 512,
    file_sha256: 'a'.repeat(64),
    mapping_version: 1,
    normalization_version: 1,
    line_count: 4,
    error_line_count: status === 'BLOCKED' ? 1 : 0,
    warning_line_count: 1,
    batches: [],
    created_by: '33333333-3333-4333-8333-333333333333',
    created_at: '2026-12-04T08:00:00.000Z',
  }) as CarrierStatementImportSummary;

test('AC-IMP-04-22: revisions render newest first with status, counts and an open action', () => {
  const html = renderToStaticMarkup(
    <ImportHistoryTable items={[summary(3, 'BLOCKED'), summary(2, 'STAGED')]} onOpen={() => {}} />
  );
  const rows = html.split('data-testid="history-row"').slice(1);
  assert.equal(rows.length, 2);
  assert.match(rows[0], /<th scope="row"[^>]*><span[^>]*>Bản <\/span>3<\/th>/);
  assert.match(rows[0], /Bị chặn/);
  assert.match(rows[0], /4 \/ 1 \/ 1/);
  assert.match(rows[1], /Đã kiểm tra, hợp lệ/);
  assert.match(html, /Mở bản 3/);
  assert.match(rows[0], /04\/12\/2026/);
  assert.match(rows[0], /data-tone="risk"/);
  assert.match(rows[1], /data-tone="ok"/);
  // The file name is the shop's own text and is escaped, never markup.
  assert.ok(!html.includes('<b>rev3</b>'));
  assert.match(html, /&lt;b&gt;rev3&lt;\/b&gt;\.csv/);
});

const failure = (kind: ReadFailure['kind'], fields: string[] = []): ReadFailure => ({
  ok: false,
  kind,
  fields,
  correlationId: 'corr-9',
});

test('AC-IMP-04-24: each read failure has fixed text, the correlation id and only its safe action', () => {
  const render = (f: ReadFailure) =>
    renderToStaticMarkup(
      <ReadFailurePanel failure={f} onRetry={() => {}} onRestart={() => {}} onSignIn={() => {}} />
    );
  const notFound = render(failure('not-found'));
  assert.match(notFound, /ngoài phạm vi tài khoản hãng/);
  assert.match(notFound, /corr-9/);
  assert.ok(!notFound.includes('Đọc lại'));
  const stale = render(failure('invalid', ['cursor:INVALID_CURSOR']));
  assert.match(stale, /Tải lại từ trang đầu/);
  const account = render(failure('invalid', ['carrier_account_id:NOT_FOUND']));
  assert.match(account, /Không tìm thấy tài khoản hãng/);
  assert.ok(!account.includes('Tải lại từ trang đầu'));
  const unknown = render(failure('unknown'));
  assert.match(unknown, /Đọc lại/);
  const session = render(failure('session'));
  assert.match(session, /Đăng nhập lại/);
  assert.ok(!session.includes('Đọc lại'));
  assert.match(render(failure('forbidden')), /reconciliation:import_settlement_bank/);
});
