import React, { useId } from 'react';
import Link from 'next/link';
import { RefreshCw } from 'lucide-react';
import {
  CorrelationId,
  LoadingPanel,
  TechnicalDetails,
} from '@/components/notifications/StatePanels';
import { formatPeriodRange, periodListFailureCopy } from './promotion-labels';
import { isAccountId } from './statement-file';
import type { PromoteStatementDialogProps } from './PromoteStatementDialog';

const TONE_CLASS = {
  warn: 'border-(--status-warn-border) bg-(--status-warn-bg) text-(--status-warn-text)',
  risk: 'border-(--status-risk-border) bg-(--status-risk-bg) text-(--status-risk-text)',
} as const;

export function PromotionPeriodPicker({
  periodsLoading,
  periodsOutcome,
  openPeriods,
  closedPeriodsCount,
  hasMorePeriods,
  manualMode,
  selectedPeriodId,
  manualPeriodId,
  missingPeriod,
  submitting,
  frozenPeriodId,
  promotionLocked,
  onSelectPeriod,
  onChangeManualPeriod,
  onReloadPeriods,
  onLoadMorePeriods,
  onSignIn,
  isUnknownRetry,
  sessionReplaced,
}: Pick<
  PromoteStatementDialogProps,
  | 'periodsLoading'
  | 'periodsOutcome'
  | 'openPeriods'
  | 'closedPeriodsCount'
  | 'hasMorePeriods'
  | 'manualMode'
  | 'selectedPeriodId'
  | 'manualPeriodId'
  | 'missingPeriod'
  | 'submitting'
  | 'frozenPeriodId'
  | 'promotionLocked'
  | 'onSelectPeriod'
  | 'onChangeManualPeriod'
  | 'onReloadPeriods'
  | 'onLoadMorePeriods'
  | 'onSignIn'
> & {
  isUnknownRetry: boolean;
  sessionReplaced: boolean;
}) {
  const periodSelectId = useId();
  const manualInputId = useId();
  const periodFailure =
    periodsOutcome && periodsOutcome.kind !== 'loaded'
      ? periodListFailureCopy(periodsOutcome)
      : null;
  const manualInvalid = manualMode && manualPeriodId.trim() !== '' && !isAccountId(manualPeriodId);

  return (
    <div className="space-y-3 border-b border-(--border-subtle) pb-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-semibold">Chọn kỳ đối soát mở cho cùng tài khoản hãng</p>
        {!sessionReplaced && !promotionLocked && !isUnknownRetry && (
          <button
            type="button"
            data-testid="promotion-periods-reload"
            className="btn-secondary min-h-10 px-3 py-1.5 text-xs"
            disabled={periodsLoading || submitting}
            onClick={onReloadPeriods}
          >
            <RefreshCw aria-hidden="true" className="h-3.5 w-3.5" />
            <span>{periodsLoading ? 'Đang tải…' : 'Tải lại kỳ mở'}</span>
          </button>
        )}
      </div>

      {periodsLoading && !periodsOutcome && (
        <LoadingPanel label="Đang tải danh sách kỳ đối soát mở" />
      )}

      {periodFailure && periodsOutcome && periodsOutcome.kind !== 'loaded' && (
        <div
          role="alert"
          data-testid={`promotion-periods-${periodsOutcome.kind}`}
          className={`space-y-1.5 rounded-lg border p-3 ${TONE_CLASS[periodFailure.tone]}`}
        >
          <p className="font-semibold">{periodFailure.title}</p>
          <p>{periodFailure.detail}</p>
          <CorrelationId disclosure value={periodsOutcome.correlationId} />
          {periodsOutcome.kind === 'session' && (
            <div className="pt-1">
              <Link href="/" className="btn-secondary" onClick={onSignIn}>
                Đăng nhập lại
              </Link>
            </div>
          )}
        </div>
      )}

      {periodsOutcome?.kind === 'loaded' && openPeriods.length > 0 && (
        <div className="space-y-1.5">
          <label htmlFor={periodSelectId} className="block font-medium">
            Kỳ đối soát đang mở
          </label>
          <select
            id={periodSelectId}
            data-testid="promotion-period-select"
            value={frozenPeriodId ?? selectedPeriodId}
            disabled={submitting || isUnknownRetry || promotionLocked || periodsLoading}
            aria-invalid={missingPeriod}
            onChange={(event) => onSelectPeriod(event.target.value)}
            className="modern-input min-h-10 w-full"
          >
            <option value="">Chọn một kỳ đối soát đang mở…</option>
            {openPeriods.map((period) => (
              <option key={period.id} value={period.id}>
                {formatPeriodRange(period)} · Đang mở
              </option>
            ))}
          </select>
          {closedPeriodsCount > 0 && (
            <p
              data-testid="promotion-closed-periods-note"
              className="text-xs text-(--text-secondary)"
            >
              Tài khoản này còn{' '}
              <span className="tabular-nums font-medium">{closedPeriodsCount}</span> kỳ đã đóng và
              không được phép chọn để chuyển bảng kê.
            </p>
          )}
          {hasMorePeriods && !isUnknownRetry && (
            <button
              type="button"
              data-testid="promotion-periods-more"
              className="btn-secondary min-h-10 px-3 py-1.5 text-xs"
              disabled={periodsLoading || submitting}
              onClick={onLoadMorePeriods}
            >
              {periodsLoading ? 'Đang tải thêm…' : 'Tải thêm kỳ đối soát'}
            </button>
          )}
        </div>
      )}

      {periodsOutcome?.kind === 'loaded' && openPeriods.length === 0 && (
        <div
          role="status"
          data-testid="promotion-no-open-periods"
          className="space-y-2 rounded-lg border border-(--border-subtle) bg-(--bg-subtle) p-3"
        >
          <p className="font-medium">
            {closedPeriodsCount > 0
              ? `Tài khoản hãng này chỉ có ${closedPeriodsCount} kỳ đã đóng, chưa có kỳ nào đang mở.`
              : 'Tài khoản hãng này chưa có kỳ đối soát đang mở.'}
          </p>
          <p className="text-xs text-(--text-secondary)">
            Chỉ có thể chuyển bảng kê vào kỳ đang mở thuộc đúng tài khoản hãng này. Hãy mở kỳ mới
            hoặc nhờ người duyệt mở lại kỳ.
          </p>
          <Link
            href="/reconciliation/settlement-periods"
            className="inline-block font-semibold text-(--primary) underline"
          >
            Đi tới quản lý kỳ đối soát
          </Link>
        </div>
      )}

      {manualMode && !sessionReplaced && (
        <div data-testid="promotion-manual-period">
          <TechnicalDetails>
            <div className="space-y-1.5">
              <label htmlFor={manualInputId} className="block font-medium">
                Mã kỳ đối soát đang mở (nhập thủ công)
              </label>
              <input
                id={manualInputId}
                data-testid="promotion-manual-period-input"
                value={frozenPeriodId ?? manualPeriodId}
                disabled={submitting || isUnknownRetry || promotionLocked}
                aria-invalid={manualInvalid || missingPeriod}
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => onChangeManualPeriod(event.target.value)}
                className="modern-input min-h-10 w-full font-mono"
              />
              {manualInvalid && (
                <p
                  role="alert"
                  data-testid="promotion-manual-period-invalid"
                  className="text-xs text-(--status-risk-text)"
                >
                  Mã kỳ đối soát không đúng định dạng.
                </p>
              )}
            </div>
          </TechnicalDetails>
        </div>
      )}

      {missingPeriod && (
        <p
          role="alert"
          data-testid="promotion-period-required"
          className="text-xs font-medium text-(--status-risk-text)"
        >
          Hãy chọn một kỳ đối soát đang mở hợp lệ trước khi xác nhận chuyển bảng kê.
        </p>
      )}
    </div>
  );
}
