'use client';

import React, { useId } from 'react';
import {
  CorrelationId,
  ForbiddenPanel,
  LoadingPanel,
} from '@/components/notifications/StatePanels';
import { formatDateTime } from '../shipment-drafts/date-time';
import { RISK, WARN } from '../shipment-drafts/DraftOutcome';
import {
  type CarrierPerformanceError,
  REPORT_FLOOR_DATE,
  type RequestedWindow,
  type WindowFieldIssue,
} from './api';
import { CapabilityOffPanel } from '../shop-entitlements/capability-off';
import { useCapability } from '../shop-entitlements/shop-entitlements';
import { CarrierPerformanceTable } from './CarrierPerformanceTable';
import { describeWindowIssue, FAILURE_TEXT, formatDate, SCOPE_META } from './labels';
import { type ReportView, useCarrierPerformance } from './useCarrierPerformance';

export interface CarrierPerformanceBodyProps {
  view: ReportView;
  draftFrom: string;
  draftTo: string;
  clientIssues: readonly WindowFieldIssue[];
  requestedWindow: RequestedWindow | null;
  staleDraft: boolean;
  onFromChange: (value: string) => void;
  onToChange: (value: string) => void;
  onApply: () => void;
  onResetDefault: () => void;
  onRetry: () => void;
}

function ValidationAlert({
  issues,
  correlationId,
  id,
}: {
  issues: readonly WindowFieldIssue[];
  correlationId: string | null;
  id: string;
}) {
  return (
    <section id={id} role="alert" data-testid="carrier-performance-validation" className={RISK}>
      <p className="font-semibold">Khoảng ngày báo cáo chưa hợp lệ</p>
      {issues.length > 0 ? (
        <ul className="list-disc space-y-1 pl-5">
          {issues.map((issue) => (
            <li key={`${issue.field}:${issue.code}`}>{describeWindowIssue(issue)}</li>
          ))}
        </ul>
      ) : (
        <p>{FAILURE_TEXT.validation}</p>
      )}
      <CorrelationId value={correlationId} />
    </section>
  );
}

function FailurePanel({
  error,
  validationId,
  onRetry,
  onResetDefault,
}: {
  error: CarrierPerformanceError;
  validationId: string;
  onRetry: () => void;
  onResetDefault: () => void;
}) {
  // FEAT-ADM-06 (QA 10/12 N1): the report answers FORBIDDEN for both causes (ADM-06 L1); /me says
  // whether the platform switched the capability off, which is not a missing role permission.
  const reportOn = useCapability('CARRIER_PERFORMANCE_READ');
  if (error.kind === 'capability_off' || (error.kind === 'forbidden' && !reportOn)) {
    return (
      <CapabilityOffPanel
        capability="CARRIER_PERFORMANCE_READ"
        correlationId={error.correlationId}
        links={[{ href: '/', label: 'Về trang tổng quan' }]}
      />
    );
  }
  if (error.kind === 'forbidden') {
    return (
      <ForbiddenPanel
        message={FAILURE_TEXT.forbidden}
        correlationId={error.correlationId}
        links={[{ href: '/', label: 'Về trang tổng quan' }]}
        onRetry={onRetry}
      />
    );
  }
  if (error.kind === 'validation') {
    return (
      <section
        id={validationId}
        role="alert"
        data-testid="carrier-performance-error-validation"
        className="modern-card space-y-3 p-5"
      >
        <h2 className="font-semibold text-(--text-primary)">Khoảng ngày không được chấp nhận</h2>
        {error.issues.length > 0 ? (
          <ul className="list-disc space-y-1 pl-5 text-sm text-(--status-risk-text)">
            {error.issues.map((issue) => (
              <li key={`${issue.field}:${issue.code}`}>{describeWindowIssue(issue)}</li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-(--text-secondary)">{FAILURE_TEXT.validation}</p>
        )}
        <CorrelationId value={error.correlationId} />
        <div className="flex flex-wrap gap-2">
          <button type="button" className="btn-secondary" onClick={onResetDefault}>
            Về mặc định 30 ngày
          </button>
        </div>
      </section>
    );
  }
  return (
    <section
      role="alert"
      data-testid={`carrier-performance-error-${error.kind}`}
      className="modern-card space-y-3 p-5"
    >
      <h2 className="font-semibold text-(--text-primary)">
        {error.kind === 'expired'
          ? 'Phiên làm việc đã thay đổi'
          : error.kind === 'busy'
            ? 'Hệ thống báo cáo đang bận'
            : 'Chưa tải được báo cáo hiệu suất hãng'}
      </h2>
      <p className="text-sm text-(--text-secondary)">{FAILURE_TEXT[error.kind]}</p>
      <CorrelationId value={error.correlationId} />
      {error.kind !== 'expired' && (
        <div className="flex flex-wrap gap-2">
          <button type="button" className="btn-secondary" onClick={onRetry}>
            Thử lại
          </button>
        </div>
      )}
    </section>
  );
}

/**
 * Pure presentation body of SCR-REPORT-01 so unit tests can assert every UI state deterministically
 * while the stateful wrapper manages AbortController, sequencing and session checks.
 */
export function CarrierPerformanceBody({
  view,
  draftFrom,
  draftTo,
  clientIssues,
  requestedWindow,
  staleDraft,
  onFromChange,
  onToChange,
  onApply,
  onResetDefault,
  onRetry,
}: CarrierPerformanceBodyProps) {
  const fromId = useId();
  const toId = useId();
  const validationId = useId();

  const isLoading = view.phase === 'loading';
  const serverValidationIssues =
    view.phase === 'failed' && view.error.kind === 'validation' ? view.error.issues : [];
  const activeIssues = clientIssues.length > 0 ? clientIssues : serverValidationIssues;
  const fromInvalid = activeIssues.some((i) => i.field === 'from');
  const toInvalid = activeIssues.some((i) => i.field === 'to');

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    onApply();
  };

  return (
    <div className="space-y-4">
      <form
        noValidate
        onSubmit={handleSubmit}
        aria-label="Lọc khoảng thời gian báo cáo hiệu suất hãng"
        className="modern-card space-y-3 p-4 sm:p-5"
        data-testid="carrier-performance-filters"
      >
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:flex lg:flex-wrap lg:items-end">
          <div className="space-y-1 lg:w-48">
            <label htmlFor={fromId} className="block text-xs font-semibold text-(--text-secondary)">
              Từ ngày (UTC+7)
            </label>
            <input
              id={fromId}
              name="from"
              type="date"
              min={REPORT_FLOOR_DATE}
              value={draftFrom}
              onChange={(event) => onFromChange(event.target.value)}
              aria-invalid={fromInvalid || undefined}
              aria-describedby={fromInvalid ? validationId : undefined}
              className="modern-input min-h-10 tabular-nums"
              data-testid="carrier-performance-from"
            />
          </div>

          <div className="space-y-1 lg:w-48">
            <label htmlFor={toId} className="block text-xs font-semibold text-(--text-secondary)">
              Đến ngày (UTC+7)
            </label>
            <input
              id={toId}
              name="to"
              type="date"
              min={REPORT_FLOOR_DATE}
              value={draftTo}
              onChange={(event) => onToChange(event.target.value)}
              aria-invalid={toInvalid || undefined}
              aria-describedby={toInvalid ? validationId : undefined}
              className="modern-input min-h-10 tabular-nums"
              data-testid="carrier-performance-to"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2 sm:col-span-2 lg:col-span-1">
            <button type="submit" className="btn-primary" data-testid="carrier-performance-apply">
              Xem báo cáo
            </button>
            <button
              type="button"
              className="btn-secondary"
              onClick={onResetDefault}
              data-testid="carrier-performance-default"
            >
              Mặc định 30 ngày
            </button>
            {requestedWindow && (
              <button
                type="button"
                className="btn-secondary"
                onClick={onResetDefault}
                data-testid="carrier-performance-clear"
              >
                Xóa bộ lọc
              </button>
            )}
            <button
              type="button"
              className="btn-secondary"
              disabled={isLoading}
              aria-busy={isLoading || undefined}
              onClick={onRetry}
              data-testid="carrier-performance-reload"
            >
              Tải lại
            </button>
          </div>
        </div>

        <p className="text-xs text-(--text-secondary)">
          Tính vận đơn không phải bản nháp theo ngày tạo (Asia/Ho_Chi_Minh, tối đa 92 ngày, từ
          01/01/1970).
        </p>

        {clientIssues.length > 0 && (
          <ValidationAlert issues={clientIssues} correlationId={null} id={validationId} />
        )}
      </form>

      {staleDraft && view.phase === 'ready' && (
        <div role="status" className={WARN} data-testid="carrier-performance-stale-window">
          Khoảng ngày vừa sửa chưa được áp dụng. Bảng bên dưới đang hiển thị số liệu của kỳ{' '}
          <strong className="tabular-nums">
            {formatDate(view.report.data.from)} – {formatDate(view.report.data.to)}
          </strong>
          . Bấm «Xem báo cáo» để cập nhật.
        </div>
      )}

      {view.phase === 'loading' && (
        <LoadingPanel label="Đang tải báo cáo hiệu suất hãng vận chuyển" />
      )}

      {view.phase === 'failed' && (
        <FailurePanel
          error={view.error}
          validationId={clientIssues.length === 0 ? validationId : `${validationId}-server`}
          onRetry={onRetry}
          onResetDefault={onResetDefault}
        />
      )}

      {view.phase === 'ready' && (
        <section
          aria-label="Kết quả so sánh hãng vận chuyển"
          className="space-y-4"
          data-testid="carrier-performance-ready"
        >
          <div className="modern-card flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-sm">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className="font-semibold text-(--text-primary) tabular-nums"
                  data-testid="carrier-performance-window"
                >
                  Kỳ báo cáo: {formatDate(view.report.data.from)} –{' '}
                  {formatDate(view.report.data.to)}
                </span>
                <span
                  className={SCOPE_META[view.report.data.scope].badgeClass}
                  data-testid="carrier-performance-scope"
                >
                  {SCOPE_META[view.report.data.scope].label}
                </span>
              </div>
              <p className="text-xs text-(--text-secondary)">
                {SCOPE_META[view.report.data.scope].description}
              </p>
            </div>
            <div
              className="text-xs text-(--text-secondary) tabular-nums"
              data-testid="carrier-performance-evaluated-at"
            >
              Tính lúc: {formatDateTime(view.report.evaluatedAt) ?? view.report.evaluatedAt} (
              {view.report.data.time_zone})
            </div>
          </div>

          {view.report.data.carriers.length === 0 ? (
            <section className="modern-card space-y-3 p-6" data-testid="carrier-performance-empty">
              <h2 className="text-base font-semibold text-(--text-primary)">
                Chưa có vận đơn nào trong kỳ này
              </h2>
              <p className="text-sm text-(--text-secondary)">
                Không có vận đơn (ngoài bản nháp) được tạo từ{' '}
                <span className="font-medium tabular-nums">
                  {formatDate(view.report.data.from)}
                </span>{' '}
                đến{' '}
                <span className="font-medium tabular-nums">{formatDate(view.report.data.to)}</span>{' '}
                trong phạm vi bạn được xem. Thử chọn khoảng ngày khác hoặc quay về mặc định 30 ngày.
              </p>
              {requestedWindow !== null && (
                <div>
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={onResetDefault}
                    data-testid="carrier-performance-empty-default"
                  >
                    Xem mặc định 30 ngày
                  </button>
                </div>
              )}
            </section>
          ) : (
            <CarrierPerformanceTable rows={view.report.data.carriers} />
          )}

          <div className="space-y-1 text-xs text-(--text-secondary)">
            <p>
              Tỷ lệ giao thành công và tỷ lệ hoàn tính trên số vận đơn đã kết thúc (Đã giao + Hoàn +
              Thất lạc / hư hỏng); hiển thị «—» khi chưa có vận đơn kết thúc. Chi phí và chênh lệch
              (VND nguyên) chỉ tính trên vận đơn đã có cước hãng thực tính.
            </p>
            <CorrelationId value={view.report.correlationId} />
          </div>
        </section>
      )}
    </div>
  );
}

/** Stateful SCR-REPORT-01 panel bound to one session token (mount with `key={token}`). */
export function CarrierPerformancePanel({
  token,
  onExpired,
}: {
  token: string;
  onExpired: () => void;
}) {
  const state = useCarrierPerformance(token, onExpired);
  return (
    <CarrierPerformanceBody
      view={state.view}
      draftFrom={state.draftFrom}
      draftTo={state.draftTo}
      clientIssues={state.clientIssues}
      requestedWindow={state.requestedWindow}
      staleDraft={state.staleDraft}
      onFromChange={state.updateFrom}
      onToChange={state.updateTo}
      onApply={state.applyWindow}
      onResetDefault={state.resetDefault}
      onRetry={state.retry}
    />
  );
}
