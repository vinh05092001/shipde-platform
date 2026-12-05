'use client';

import React from 'react';
import Link from 'next/link';
import type { CarrierStatementValidation } from '@shipde/contracts';
import { CorrelationId, LoadingPanel } from '@/components/notifications/StatePanels';
import { issueCodeText } from './labels';
import { useStatementValidation } from './useStatementValidation';
import { REASON_TEXT, VALIDATION_MESSAGES, headlineOf, rowsLine } from './validation-labels';

type Report = CarrierStatementValidation;
type Group = Report['issues'][number];

const TONE = {
  ok: 'border-(--status-ok-border) bg-(--status-ok-bg) text-(--status-ok-text)',
  warn: 'border-(--status-warn-border) bg-(--status-warn-bg) text-(--status-warn-text)',
  risk: 'border-(--status-risk-border) bg-(--status-risk-bg) text-(--status-risk-text)',
};

/**
 * SCR-IMPORT-01 validation panel (FEAT-IMP-02 Slice B1, D13-D17): the A1 report of one import.
 * Mount with `key={importId}` so a new upload starts it empty.
 */
export function StatementValidationPanel({
  token,
  importId,
  onSignIn,
}: {
  token: string;
  importId: string;
  onSignIn: () => void;
}) {
  const { outcome, loading, reload } = useStatementValidation(token, importId);
  const kind = outcome?.kind;
  const message = kind && kind !== 'loaded' ? VALIDATION_MESSAGES[kind] : null;
  return (
    <section
      aria-labelledby="statement-validation-heading"
      className="modern-card space-y-3 p-5 text-sm"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="statement-validation-heading" className="text-base font-semibold">
          Kiểm tra trước khi dùng bảng kê
        </h2>
        {(kind === 'loaded' || message?.canReload) && (
          <button type="button" className="btn-secondary" disabled={loading} onClick={reload}>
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
          <CorrelationId value={outcome.correlationId} />
          {outcome.kind === 'session' && (
            <Link href="/" className="btn-primary" onClick={onSignIn}>
              Đăng nhập lại
            </Link>
          )}
        </div>
      )}
      {outcome?.report && <ValidationReport report={outcome.report} />}
    </section>
  );
}

/** The loaded report (D16): headline, reasons, line accounting, batch counts, issue groups. */
export function ValidationReport({ report }: { report: Report }) {
  const headline = headlineOf(report);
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
      />
      <IssueGroups
        title={`Cảnh báo (không chặn): ${report.non_blocking.issue_count} vấn đề trên ${report.non_blocking.line_count} dòng`}
        testId="validation-warning"
        groups={warning}
      />
    </div>
  );
}

function IssueGroups({
  title,
  testId,
  groups,
}: {
  title: string;
  testId: string;
  groups: Group[];
}) {
  if (groups.length === 0)
    return (
      <p data-testid={`${testId}-none`} className="text-(--text-secondary)">
        {title}.
      </p>
    );
  return (
    <div className="overflow-x-auto">
      <table className="w-full">
        <caption className="text-left font-medium">{title}</caption>
        <thead>
          <tr className="text-left text-(--text-secondary)">
            <th scope="col">Cột</th>
            <th scope="col">Vấn đề</th>
            <th scope="col">Số vấn đề</th>
            <th scope="col">Số dòng</th>
            <th scope="col">Các dòng đầu</th>
          </tr>
        </thead>
        <tbody>
          {groups.map((group) => (
            <tr key={`${group.field}-${group.code}`} data-testid={testId}>
              <td className="font-mono">{group.field}</td>
              <td>{issueCodeText(group.code)}</td>
              <td>{group.issue_count}</td>
              <td>{group.line_count}</td>
              <td>{rowsLine(group)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
