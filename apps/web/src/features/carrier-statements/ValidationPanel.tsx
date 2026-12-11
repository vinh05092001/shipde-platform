'use client';

import React from 'react';
import Link from 'next/link';
import type { CarrierStatementValidation } from '@shipde/contracts';
import { CorrelationId, LoadingPanel } from '@/components/notifications/StatePanels';
import { issueCodeText } from './labels';
import { issueFieldText } from './validation-labels';
import { useStatementValidation } from './useStatementValidation';
import { useValidationIssues } from './useValidationIssues';
import { isValidationCode, isValidationField } from './validation-issues-decode';
import { ValidationIssuesView } from './ValidationIssuesSection';
import {
  REASON_TEXT,
  VALIDATION_MESSAGES,
  headlineOf,
  rowsLine,
  type PromotionReceipt,
} from './validation-labels';

type Report = CarrierStatementValidation;
type Group = Report['issues'][number];

const TONE = {
  ok: 'border-(--status-ok-border) bg-(--status-ok-bg) text-(--status-ok-text)',
  warn: 'border-(--status-warn-border) bg-(--status-warn-bg) text-(--status-warn-text)',
  risk: 'border-(--status-risk-border) bg-(--status-risk-bg) text-(--status-risk-text)',
};

/**
 * SCR-IMPORT-01 validation panel (FEAT-IMP-02 Slice B1 + B2, D13–D21): the A1 report and A2 paged
 * issue lines of one import. Mount with `key={importId}` so a new upload starts it empty.
 */
export function StatementValidationPanel({
  token,
  importId,
  onSignIn,
  promotionReceipt,
}: {
  token: string;
  importId: string;
  onSignIn: () => void;
  promotionReceipt?: PromotionReceipt;
}) {
  const { outcome, loading, reload } = useStatementValidation(token, importId);
  const report = outcome?.report ?? null;
  const issues = useValidationIssues({ token, importId, reportToken: report });
  const kind = outcome?.kind;
  const message = kind && kind !== 'loaded' ? VALIDATION_MESSAGES[kind] : null;

  const inspectGroup = (group: Group) => {
    issues.applyFilter({
      severity: group.severity,
      field: isValidationField(group.field) ? group.field : null,
      code: isValidationCode(group.code) ? group.code : null,
    });
  };

  return (
    <section
      aria-labelledby="statement-validation-heading"
      className="modern-card space-y-4 p-5 text-sm"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="statement-validation-heading" className="text-base font-semibold">
          Kiểm tra trước khi dùng bảng kê
        </h2>
        {(kind === 'loaded' || message?.canReload) && (
          <button
            type="button"
            className="btn-secondary min-h-10 rounded-lg px-3 py-2"
            disabled={loading}
            onClick={reload}
          >
            {loading ? 'Đang tải…' : 'Tải lại'}
          </button>
        )}
      </div>
      {loading && !outcome && <LoadingPanel label="Đang tải kết quả kiểm tra bảng kê" />}
      {message && outcome && (
        <div
          role="alert"
          data-testid={`validation-${outcome.kind}`}
          className={`space-y-1 rounded-lg border p-3 ${TONE[message.tone]}`}
        >
          <p className="font-semibold">{message.title}</p>
          <p>{message.detail}</p>
          <CorrelationId disclosure value={outcome.correlationId} />
          {outcome.kind === 'session' && (
            <Link href="/" className="btn-primary" onClick={onSignIn}>
              Đăng nhập lại
            </Link>
          )}
        </div>
      )}
      {report && (
        <>
          <ValidationReport
            report={report}
            onInspectGroup={inspectGroup}
            promotionReceipt={promotionReceipt}
          />
          <ValidationIssuesView
            report={report}
            filter={issues.filter}
            pageNumber={issues.pageNumber}
            outcome={issues.outcome}
            loading={issues.loading}
            hasPrev={issues.hasPrev}
            hasNext={issues.hasNext}
            onSeverityChange={issues.setSeverity}
            onFieldChange={issues.setField}
            onCodeChange={issues.setCode}
            onClearFilters={issues.clearFilters}
            onPrevPage={issues.prevPage}
            onNextPage={issues.nextPage}
            onRetry={issues.retry}
            onRestart={issues.restartFirstPage}
            onSignIn={onSignIn}
          />
        </>
      )}
    </section>
  );
}

/** The loaded report (D16): headline, reasons, line accounting, batch counts, issue groups. */
export function ValidationReport({
  report,
  onInspectGroup,
  promotionReceipt,
}: {
  report: Report;
  promotionReceipt?: PromotionReceipt;
  onInspectGroup?: (group: Group) => void;
}) {
  const headline = headlineOf(report, promotionReceipt);
  const { lines, batches } = report;
  const blocking = report.issues.filter((g) => g.severity === 'BLOCKING');
  const warning = report.issues.filter((g) => g.severity === 'WARNING');
  return (
    <div data-testid="validation-loaded" className="space-y-3">
      <div
        role="status"
        data-testid={`validation-headline-${headline.tone}`}
        className={`space-y-1 rounded-lg border p-3 ${TONE[headline.tone]}`}
      >
        <p className="font-semibold">{headline.title}</p>
        <p>{headline.detail}</p>
        {report.blocking_reasons.length > 0 && (
          <ul className="list-disc pl-5">
            {report.blocking_reasons.map((reason) => (
              <li key={reason} data-testid="validation-reason">
                {REASON_TEXT[reason]}
              </li>
            ))}
          </ul>
        )}
      </div>
      {!lines.accounted && (
        <p
          role="alert"
          data-testid="validation-unaccounted"
          className={`rounded-lg border p-3 ${TONE.risk}`}
        >
          {`Ghi nhận lúc nhập ${lines.declared} dòng, hiện lưu ${lines.stored} dòng; số dòng hoặc trạng thái không khớp với lúc nhập. Không dùng bảng kê này và báo cho bộ phận hỗ trợ.`}
        </p>
      )}
      <dl className="grid grid-cols-2 gap-x-4 gap-y-1 sm:grid-cols-4">
        <dt className="text-(--text-secondary)">Dòng lúc nhập</dt>
        <dd data-testid="validation-declared">{lines.declared}</dd>
        <dt className="text-(--text-secondary)">Dòng đã lưu</dt>
        <dd data-testid="validation-stored">{lines.stored}</dd>
        <dt className="text-(--text-secondary)">Hợp lệ / cảnh báo / lỗi</dt>
        <dd data-testid="validation-statuses">
          {lines.valid} / {lines.warning} / {lines.error}
        </dd>
        <dt className="text-(--text-secondary)">Dòng trống bỏ qua</dt>
        <dd data-testid="validation-blank">{lines.blank_rows_skipped}</dd>
        <dt className="text-(--text-secondary)">Lô khớp / không khớp / không kiểm được</dt>
        <dd data-testid="validation-batches">
          {batches.matched} / {batches.mismatch} / {batches.unverifiable} (của {batches.total})
        </dd>
      </dl>
      <IssueGroups
        title={`Vấn đề chặn: ${report.blocking.issue_count} vấn đề trên ${report.blocking.line_count} dòng`}
        testId="validation-blocking"
        groups={blocking}
        onInspectGroup={onInspectGroup}
      />
      <IssueGroups
        title={`Cảnh báo (không chặn): ${report.non_blocking.issue_count} vấn đề trên ${report.non_blocking.line_count} dòng`}
        testId="validation-warning"
        groups={warning}
        onInspectGroup={onInspectGroup}
      />
    </div>
  );
}

function IssueGroups({
  title,
  testId,
  groups,
  onInspectGroup,
}: {
  title: string;
  testId: string;
  groups: Group[];
  onInspectGroup?: (group: Group) => void;
}) {
  if (groups.length === 0)
    return (
      <p data-testid={`${testId}-none`} className="text-(--text-secondary)">
        {title}.
      </p>
    );
  return (
    <div className="max-w-full overflow-x-auto">
      <table className="w-full border-collapse">
        <caption className="pb-1.5 text-left font-medium">{title}</caption>
        <thead>
          <tr className="border-b border-(--border-subtle) text-left text-(--text-secondary)">
            <th scope="col" className="py-1.5 pr-3">
              <span className="sm:hidden">Vấn đề</span>
              <span className="hidden sm:inline">Cột</span>
            </th>
            <th scope="col" className="hidden py-1.5 pr-3 sm:table-cell">
              Vấn đề
            </th>
            <th scope="col" className="hidden py-1.5 pr-3 sm:table-cell">
              Số vấn đề
            </th>
            <th scope="col" className="hidden py-1.5 pr-3 sm:table-cell">
              Số dòng
            </th>
            <th scope="col" className="py-1.5">
              Các dòng đầu
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-(--border-subtle)">
          {groups.map((group) => (
            <tr key={`${group.field}-${group.code}`} data-testid={testId}>
              <td className="py-2 pr-3 align-top sm:align-middle">
                <span>{issueFieldText(group.field)}</span>
                <span className="mt-1 block sm:hidden">{issueCodeText(group.code)}</span>
                <span className="mt-1 block text-xs tabular-nums text-(--text-secondary) sm:hidden">
                  {group.issue_count} vấn đề · {group.line_count} dòng
                </span>
              </td>
              <td className="hidden py-2 pr-3 sm:table-cell">{issueCodeText(group.code)}</td>
              <td className="hidden py-2 pr-3 tabular-nums sm:table-cell">{group.issue_count}</td>
              <td className="hidden py-2 pr-3 tabular-nums sm:table-cell">{group.line_count}</td>
              <td className="py-2 tabular-nums">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span>{rowsLine(group)}</span>
                  {onInspectGroup && (
                    <button
                      type="button"
                      data-testid={`validation-inspect-${group.field}-${group.code}`}
                      className="btn-secondary min-h-10 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-xs"
                      onClick={() => onInspectGroup(group)}
                    >
                      Xem các dòng
                    </button>
                  )}
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
