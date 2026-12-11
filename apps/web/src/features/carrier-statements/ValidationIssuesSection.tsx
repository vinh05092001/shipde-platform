'use client';

import React, { useId } from 'react';
import Link from 'next/link';
import type { CarrierStatementValidation } from '@shipde/contracts';
import { Filter, RotateCcw } from 'lucide-react';
import { CorrelationId } from '@/components/notifications/StatePanels';
import { ValidationIssueTable } from './ValidationIssueTable';
import { ValidationIssueFilters } from './ValidationIssueFilters';
import type { ValidationIssuesOutcome } from './validation-issues-api';
import {
  isIssueFilterEmpty,
  type ValidationIssueCode,
  type ValidationIssueField,
  type ValidationIssueFilter,
  type ValidationIssueSeverity,
} from './validation-issues-decode';
import {
  activeFilterDescriptions,
  issueActionGuidance,
  issuePageSummary,
  VALIDATION_ISSUES_MESSAGES,
} from './validation-labels';

const TONE = {
  warn: 'border-(--status-warn-border) bg-(--status-warn-bg) text-(--status-warn-text)',
  risk: 'border-(--status-risk-border) bg-(--status-risk-bg) text-(--status-risk-text)',
};

export interface ValidationIssuesViewProps {
  report: CarrierStatementValidation;
  filter: ValidationIssueFilter;
  pageNumber: number;
  outcome: ValidationIssuesOutcome | null;
  loading: boolean;
  hasPrev: boolean;
  hasNext: boolean;
  onSeverityChange: (severity: ValidationIssueSeverity | null) => void;
  onFieldChange: (field: ValidationIssueField | null) => void;
  onCodeChange: (code: ValidationIssueCode | null) => void;
  onClearFilters: () => void;
  onPrevPage: () => void;
  onNextPage: () => void;
  onRetry: () => void;
  onRestart: () => void;
  onSignIn: () => void;
}

/**
 * Pure presentational view of the paged issue-lines section (FEAT-IMP-02 Slice B2, D18–D21).
 * Separated from the B1 summary by a hairline (no nested card inside card).
 */
export function ValidationIssuesView({
  report,
  filter,
  pageNumber,
  outcome,
  loading,
  hasPrev,
  hasNext,
  onSeverityChange,
  onFieldChange,
  onCodeChange,
  onClearFilters,
  onPrevPage,
  onNextPage,
  onRetry,
  onRestart,
  onSignIn,
}: ValidationIssuesViewProps) {
  const headingId = useId();

  const kind = outcome?.kind;
  const locked =
    kind === 'forbidden' || kind === 'not-found' || kind === 'session' || kind === 'replaced';
  const message = kind && kind !== 'loaded' ? VALIDATION_ISSUES_MESSAGES[kind] : null;
  const page = outcome?.kind === 'loaded' ? outcome.page : undefined;
  const filtered = !isIssueFilterEmpty(filter);
  const activeFilters = activeFilterDescriptions(filter);

  return (
    <div
      aria-labelledby={headingId}
      data-testid="validation-issues-section"
      className="space-y-3 border-t border-(--border-subtle) pt-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="space-y-0.5">
          <h3 id={headingId} className="flex items-center gap-1.5 text-sm font-semibold">
            <Filter aria-hidden="true" className="h-4 w-4 text-(--text-secondary)" />
            <span>Chi tiết từng dòng có vấn đề</span>
          </h3>
          <p className="text-xs text-(--text-secondary)">
            Chỉ hiển thị số dòng, trạng thái dòng và vấn đề theo bộ lọc; không hiển thị hay đưa mã
            vận đơn, người thanh toán lên URL.
          </p>
        </div>
        {filtered && !locked && (
          <button
            type="button"
            data-testid="validation-issues-clear"
            className="btn-secondary inline-flex min-h-10 items-center gap-1.5 rounded-lg px-3 py-2 text-xs"
            onClick={onClearFilters}
          >
            <RotateCcw aria-hidden="true" className="h-3.5 w-3.5" />
            <span>Xóa bộ lọc</span>
          </button>
        )}
      </div>

      <ValidationIssueFilters
        filter={filter}
        locked={locked}
        onSeverityChange={onSeverityChange}
        onFieldChange={onFieldChange}
        onCodeChange={onCodeChange}
      />

      {activeFilters.length > 0 && (
        <p
          data-testid="validation-issues-active-filters"
          className="text-xs text-(--text-secondary)"
        >
          Đang lọc: {activeFilters.join(' · ')}
        </p>
      )}

      {loading && (
        <div
          role="status"
          data-testid="validation-issues-loading"
          className="space-y-2 rounded-lg border border-(--border-subtle) bg-(--bg-subtle) p-3"
        >
          <p className="text-xs font-medium text-(--text-secondary)">
            Đang tải danh sách dòng có vấn đề (trang {pageNumber})…
          </p>
          <div aria-hidden="true" className="h-8 animate-pulse rounded bg-(--bg-card)" />
          <div aria-hidden="true" className="h-8 animate-pulse rounded bg-(--bg-card)" />
        </div>
      )}

      {!loading && message && outcome && (
        <div
          role="alert"
          data-testid={`validation-issues-${outcome.kind}`}
          className={`space-y-2 rounded-lg border p-3 ${TONE[message.tone]}`}
        >
          <p className="font-semibold">{message.title}</p>
          <p>{message.detail}</p>
          <CorrelationId disclosure value={outcome.correlationId} />
          <div className="flex flex-wrap gap-2 pt-1">
            {message.canRetry && (
              <button
                type="button"
                data-testid="validation-issues-retry"
                className="btn-secondary min-h-10 rounded-lg px-3 py-2 text-sm"
                onClick={onRetry}
              >
                Thử lại
              </button>
            )}
            {(message.canRestart || (message.canRetry && pageNumber > 1)) && (
              <button
                type="button"
                data-testid="validation-issues-restart"
                className="btn-secondary min-h-10 rounded-lg px-3 py-2 text-sm"
                onClick={onRestart}
              >
                Tải lại từ trang đầu
              </button>
            )}
            {outcome.kind === 'session' && (
              <Link
                href="/"
                className="btn-primary inline-flex min-h-10 items-center rounded-lg px-3 py-2 text-sm"
                onClick={onSignIn}
              >
                Đăng nhập lại
              </Link>
            )}
          </div>
        </div>
      )}

      {!loading && page && (
        <div className="space-y-3">
          <div
            data-testid="validation-issues-summary"
            className="space-y-1 rounded-lg border border-(--border-subtle) bg-(--bg-subtle) p-3 text-xs"
          >
            <p className="font-medium text-(--text-primary)">
              {issuePageSummary(pageNumber, page.items, hasNext)}
            </p>
            <p className="text-(--text-secondary)">
              {issueActionGuidance(report, filter, page.items)}
            </p>
          </div>

          {page.items.length === 0 ? (
            <div
              data-testid="validation-issues-empty"
              className="space-y-2 rounded-lg border border-(--border-subtle) p-4 text-sm text-(--text-secondary)"
            >
              <p>
                {filtered
                  ? 'Không có dòng nào phù hợp với điều kiện lọc hiện tại.'
                  : 'Bảng kê này không có dòng nào ghi nhận lỗi hay cảnh báo.'}
              </p>
              {filtered && (
                <button
                  type="button"
                  className="btn-secondary min-h-10 rounded-lg px-3 py-2 text-sm"
                  onClick={onClearFilters}
                >
                  Xóa bộ lọc
                </button>
              )}
            </div>
          ) : (
            <ValidationIssueTable items={page.items} pageNumber={pageNumber} />
          )}

          {(page.items.length > 0 || hasPrev) && (
            <nav
              aria-label="Phân trang dòng có vấn đề"
              data-testid="validation-issues-pagination"
              className="flex items-center justify-between gap-2 pt-1"
            >
              <button
                type="button"
                data-testid="validation-issues-prev"
                className="btn-secondary min-h-10 shrink-0 rounded-lg px-2.5 py-2 text-xs sm:px-3 sm:text-sm"
                disabled={loading || !hasPrev}
                onClick={onPrevPage}
              >
                Trang trước
              </button>
              <span
                data-testid="validation-issues-page"
                className="text-center text-xs font-medium text-(--text-secondary) tabular-nums"
              >
                Trang {pageNumber}
                {hasNext ? ' · Còn trang sau' : ' · Trang cuối'}
              </span>
              <button
                type="button"
                data-testid="validation-issues-next"
                className="btn-secondary min-h-10 shrink-0 rounded-lg px-2.5 py-2 text-xs sm:px-3 sm:text-sm"
                disabled={loading || !hasNext}
                onClick={onNextPage}
              >
                Trang sau
              </button>
            </nav>
          )}
        </div>
      )}
    </div>
  );
}
