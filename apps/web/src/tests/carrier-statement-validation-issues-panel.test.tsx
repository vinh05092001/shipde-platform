import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { CarrierStatementValidation } from '@shipde/contracts';
import { decodeValidation } from '@/features/carrier-statements/validation-decode';
import {
  decodeValidationIssues,
  EMPTY_ISSUE_FILTER,
  type ValidationIssueFilter,
} from '@/features/carrier-statements/validation-issues-decode';
import {
  ValidationIssuesView,
  type ValidationIssuesViewProps,
} from '@/features/carrier-statements/ValidationIssuesSection';
import {
  blockedIssuesPage1,
  blockedReport,
  emptyIssuesPage,
  IMPORT,
  ok,
  stagedIssuesPage,
  stagedReport,
} from './carrier-statement-validation-fixture';

// FEAT-IMP-02 Slice B2 (AC-IMP-02-13, AC-IMP-02-15, D21): all UI states of ValidationIssuesView.
const noop = () => {};
const decodedReport = (raw: Record<string, unknown>): CarrierStatementValidation => {
  const report = decodeValidation(ok(raw), IMPORT);
  assert.ok(report);
  return report;
};

function renderIssues(
  over: Partial<ValidationIssuesViewProps> = {},
  reportRaw: Record<string, unknown> = blockedReport()
): string {
  const props: ValidationIssuesViewProps = {
    report: decodedReport(reportRaw),
    filter: EMPTY_ISSUE_FILTER,
    pageNumber: 1,
    outcome: null,
    loading: false,
    hasPrev: false,
    hasNext: false,
    onSeverityChange: noop,
    onFieldChange: noop,
    onCodeChange: noop,
    onClearFilters: noop,
    onPrevPage: noop,
    onNextPage: noop,
    onRetry: noop,
    onRestart: noop,
    onSignIn: noop,
    ...over,
  };
  return renderToStaticMarkup(<ValidationIssuesView {...props} />);
}

test('AC-IMP-02-13: renders paged issue lines with Vietnamese labels, actionable summary, and pagination controls', () => {
  const page = decodeValidationIssues(ok(blockedIssuesPage1()), {
    importId: IMPORT,
    filter: EMPTY_ISSUE_FILTER,
    limit: 20,
  });
  assert.ok(page);

  const html = renderIssues({
    outcome: { kind: 'loaded', correlationId: 'corr-issues-1', page },
    pageNumber: 1,
    hasPrev: false,
    hasNext: true,
  });

  assert.ok(html.includes('data-testid="validation-issues-table"'));
  assert.ok(
    html.includes(
      'Trang 1 · 2 dòng (dòng 2–4; 1 dòng lỗi chặn, 1 dòng cảnh báo) · còn trang tiếp theo'
    )
  );
  assert.ok(html.includes('Sửa đúng các dòng bị chặn trong tệp CSV gốc'));
  assert.ok(html.includes('Tiền thu hộ (COD)'));
  assert.doesNotMatch(html, />cod_vnd</);
  assert.ok(html.includes('Số tiền không phải số nguyên VND hợp lệ'));
  assert.doesNotMatch(html, />INVALID_AMOUNT</);
  assert.ok(html.includes('Khối lượng tính cước'));
  assert.match(html, /value="DATA_INCOMPLETE">Thiếu dữ liệu \(chỉ cảnh báo\)<\/option>/);
  assert.ok(html.includes('Trang 1 · Còn trang sau'));
  assert.ok(html.includes('data-testid="validation-issues-prev"'));
  assert.ok(html.includes('data-testid="validation-issues-next"'));

  // STAGED warning-only report preserves B1 non-blocking guidance.
  const warnPage = decodeValidationIssues(ok(stagedIssuesPage()), {
    importId: IMPORT,
    filter: EMPTY_ISSUE_FILTER,
    limit: 20,
  });
  assert.ok(warnPage);
  const warnHtml = renderIssues(
    {
      outcome: { kind: 'loaded', correlationId: 'corr-issues-warn', page: warnPage },
      hasNext: false,
    },
    stagedReport()
  );
  assert.ok(warnHtml.includes('chỉ mang cảnh báo không chặn bảng kê'));
  assert.ok(warnHtml.includes('Trang 1 · Trang cuối'));
});

test('AC-IMP-02-13: renders loading, clean empty, and filtered empty states with clear-filter CTA', () => {
  const loadingHtml = renderIssues({ loading: true, pageNumber: 2 });
  assert.ok(loadingHtml.includes('data-testid="validation-issues-loading"'));
  assert.ok(loadingHtml.includes('Đang tải danh sách dòng có vấn đề (trang 2)'));

  const empty = decodeValidationIssues(ok(emptyIssuesPage()), {
    importId: IMPORT,
    filter: EMPTY_ISSUE_FILTER,
    limit: 20,
  });
  assert.ok(empty);

  const cleanEmptyHtml = renderIssues(
    { outcome: { kind: 'loaded', correlationId: 'corr-empty', page: empty } },
    stagedReport({ non_blocking: { line_count: 0, issue_count: 0 }, issues: [] })
  );
  assert.ok(cleanEmptyHtml.includes('data-testid="validation-issues-empty"'));
  assert.ok(cleanEmptyHtml.includes('không có dòng nào ghi nhận lỗi hay cảnh báo'));
  assert.ok(!cleanEmptyHtml.includes('data-testid="validation-issues-clear"'));

  const activeFilter: ValidationIssueFilter = {
    severity: 'BLOCKING',
    field: 'waybill',
    code: 'REQUIRED',
  };
  const filteredEmptyHtml = renderIssues({
    filter: activeFilter,
    outcome: { kind: 'loaded', correlationId: 'corr-empty-filtered', page: empty },
  });
  assert.ok(filteredEmptyHtml.includes('data-testid="validation-issues-empty"'));
  assert.ok(filteredEmptyHtml.includes('data-testid="validation-issues-active-filters"'));
  assert.ok(filteredEmptyHtml.includes('Mức độ: Chặn'));
  assert.ok(filteredEmptyHtml.includes('Cột: Mã vận đơn'));
  assert.ok(filteredEmptyHtml.includes('Vấn đề: Thiếu giá trị'));
  assert.ok(filteredEmptyHtml.includes('data-testid="validation-issues-clear"'));
  assert.ok(filteredEmptyHtml.includes('Xóa bộ lọc'));
});

test('AC-IMP-02-15: renders permission (403), not-found (404), session (401), replaced, stale-cursor, and retryable error states', () => {
  const forbidden = renderIssues({
    outcome: { kind: 'forbidden', correlationId: 'corr-403' },
  });
  assert.ok(forbidden.includes('data-testid="validation-issues-forbidden"'));
  assert.match(forbidden, /Liên hệ chủ cửa hàng để được cấp quyền nhập bảng kê hãng/);
  assert.ok(forbidden.includes('corr-403'));
  assert.ok(!forbidden.includes('data-testid="validation-issues-retry"'));

  const notFound = renderIssues({
    outcome: { kind: 'not-found', correlationId: 'corr-404' },
  });
  assert.ok(notFound.includes('data-testid="validation-issues-not-found"'));
  assert.ok(notFound.includes('corr-404'));
  assert.ok(!notFound.includes('data-testid="validation-issues-retry"'));

  const session = renderIssues({
    outcome: { kind: 'session', correlationId: 'corr-401' },
  });
  assert.ok(session.includes('data-testid="validation-issues-session"'));
  assert.ok(session.includes('Đăng nhập lại'));
  assert.ok(session.includes('corr-401'));

  const replaced = renderIssues({
    outcome: { kind: 'replaced', correlationId: 'corr-replaced' },
  });
  assert.ok(replaced.includes('data-testid="validation-issues-replaced"'));
  assert.ok(replaced.includes('Tải lại trang'));
  assert.ok(!replaced.includes('Đăng nhập lại'));

  const staleCursor = renderIssues({
    pageNumber: 2,
    outcome: { kind: 'stale-cursor', correlationId: 'corr-cursor' },
  });
  assert.ok(staleCursor.includes('data-testid="validation-issues-stale-cursor"'));
  assert.ok(staleCursor.includes('data-testid="validation-issues-restart"'));
  assert.ok(staleCursor.includes('Tải lại từ trang đầu'));
  assert.ok(!staleCursor.includes('data-testid="validation-issues-retry"'));

  const unknownPage2 = renderIssues({
    pageNumber: 2,
    outcome: { kind: 'unknown', correlationId: 'corr-503' },
  });
  assert.ok(unknownPage2.includes('data-testid="validation-issues-unknown"'));
  assert.ok(unknownPage2.includes('data-testid="validation-issues-retry"'));
  assert.ok(unknownPage2.includes('data-testid="validation-issues-restart"'));
  assert.ok(unknownPage2.includes('Không có gì thay đổi'));
  assert.ok(unknownPage2.includes('corr-503'));
});
