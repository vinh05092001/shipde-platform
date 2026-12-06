'use client';

import React, { useId } from 'react';
import Link from 'next/link';
import type { CarrierStatementImport, SettlementPeriod } from '@shipde/contracts';
import { AlertTriangle, RefreshCw } from 'lucide-react';
import { CorrelationId, LoadingPanel } from '@/components/notifications/StatePanels';
import { Sheet } from '@/components/ui/sheet';
import type { PeriodListOutcome, PromotionOutcome } from './promotion-api';
import { summarizeStatementNetVnd } from './promotion-decode';
import {
  formatBigIntVnd,
  formatPeriodRange,
  periodListFailureCopy,
  promotionFailureCopy,
} from './promotion-labels';
import { isAccountId } from './statement-file';

const TONE_CLASS = {
  warn: 'border-(--status-warn-border) bg-(--status-warn-bg) text-(--status-warn-text)',
  risk: 'border-(--status-risk-border) bg-(--status-risk-bg) text-(--status-risk-text)',
} as const;

export interface PromoteStatementDialogProps {
  statement: CarrierStatementImport;
  periodsLoading: boolean;
  periodsOutcome: PeriodListOutcome | null;
  openPeriods: readonly SettlementPeriod[];
  closedPeriodsCount: number;
  hasMorePeriods: boolean;
  manualMode: boolean;
  selectedPeriodId: string;
  manualPeriodId: string;
  selectedPeriod: SettlementPeriod | null;
  activePeriodId: string;
  periodReady: boolean;
  confirmed: boolean;
  missingPeriod: boolean;
  missingConfirm: boolean;
  submitting: boolean;
  promotionOutcome: PromotionOutcome | null;
  frozenPeriodId: string | null;
  promotionLocked: boolean;
  onSelectPeriod: (periodId: string) => void;
  onChangeManualPeriod: (value: string) => void;
  onReloadPeriods: () => void;
  onLoadMorePeriods: () => void;
  onConfirmChange: (checked: boolean) => void;
  onCancelUnknownRetry: () => void;
  onSubmit: () => void;
  onClose: () => void;
  onSignIn: () => void;
}

/**
 * FEAT-IMP-04 Slice B3 (D41): explicit confirmation dialog body for promoting a STAGED carrier
 * statement into an OPEN audit period. Exported separately so SSR unit tests verify every state.
 */
export function PromoteStatementDialogBody({
  statement,
  periodsLoading,
  periodsOutcome,
  openPeriods,
  closedPeriodsCount,
  hasMorePeriods,
  manualMode,
  selectedPeriodId,
  manualPeriodId,
  selectedPeriod,
  activePeriodId,
  periodReady,
  confirmed,
  missingPeriod,
  missingConfirm,
  submitting,
  promotionOutcome,
  frozenPeriodId,
  promotionLocked,
  onSelectPeriod,
  onChangeManualPeriod,
  onReloadPeriods,
  onLoadMorePeriods,
  onConfirmChange,
  onCancelUnknownRetry,
  onSubmit,
  onClose,
  onSignIn,
}: PromoteStatementDialogProps) {
  const periodSelectId = useId();
  const manualInputId = useId();
  const net = summarizeStatementNetVnd(statement.batches);
  const periodFailure =
    periodsOutcome && periodsOutcome.kind !== 'loaded'
      ? periodListFailureCopy(periodsOutcome)
      : null;
  const promoteFailure =
    promotionOutcome && promotionOutcome.kind !== 'promoted'
      ? promotionFailureCopy(promotionOutcome)
      : null;

  const isUnknownRetry = frozenPeriodId !== null && promotionOutcome?.kind === 'unknown';
  const sessionReplaced =
    periodsOutcome?.kind === 'replaced' || promotionOutcome?.kind === 'replaced';
  const periodDisplay = selectedPeriod
    ? `${formatPeriodRange(selectedPeriod)} (${selectedPeriod.id})`
    : activePeriodId
      ? activePeriodId
      : 'Chưa chọn kỳ đối soát mở';
  const manualInvalid = manualMode && manualPeriodId.trim() !== '' && !isAccountId(manualPeriodId);

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    onSubmit();
  };

  return (
    <form
      data-testid="statement-promotion-dialog"
      onSubmit={handleSubmit}
      className="flex flex-col text-sm text-(--text-primary)"
      noValidate
    >
      <div className="shell-command-results flex-1">
        <div className="space-y-4 p-3">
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
                <CorrelationId value={periodsOutcome.correlationId} />
                {periodsOutcome.kind === 'session' && (
                  <div className="pt-1">
                    <Link href="/" className="btn-primary" onClick={onSignIn}>
                      Đăng nhập lại
                    </Link>
                  </div>
                )}
              </div>
            )}

            {periodsOutcome?.kind === 'loaded' && openPeriods.length > 0 && (
              <div className="space-y-1.5">
                <label htmlFor={periodSelectId} className="block font-medium">
                  Kỳ đối soát đang mở (OPEN)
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
                      {formatPeriodRange(period)} · Đang mở ({period.id.slice(0, 8)}…)
                    </option>
                  ))}
                </select>
                {closedPeriodsCount > 0 && (
                  <p
                    data-testid="promotion-closed-periods-note"
                    className="text-xs text-(--text-secondary)"
                  >
                    Tài khoản này còn{' '}
                    <span className="tabular-nums font-medium">{closedPeriodsCount}</span> kỳ đã
                    đóng (CLOSED) và không được phép chọn để chuyển bảng kê.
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
                    ? `Tài khoản hãng này chỉ có ${closedPeriodsCount} kỳ đã đóng (CLOSED), chưa có kỳ nào đang mở.`
                    : 'Tài khoản hãng này chưa có kỳ đối soát đang mở (OPEN).'}
                </p>
                <p className="text-xs text-(--text-secondary)">
                  Chỉ có thể chuyển bảng kê vào kỳ đang mở thuộc đúng tài khoản hãng này. Hãy mở kỳ
                  mới hoặc nhờ người duyệt mở lại kỳ.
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
              <div className="space-y-1.5">
                <label htmlFor={manualInputId} className="block font-medium">
                  Mã kỳ đối soát mở (UUID) — nhập thủ công
                </label>
                <input
                  id={manualInputId}
                  data-testid="promotion-manual-period-input"
                  value={frozenPeriodId ?? manualPeriodId}
                  disabled={submitting || isUnknownRetry || promotionLocked}
                  aria-invalid={manualInvalid || missingPeriod}
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
                  onChange={(event) => onChangeManualPeriod(event.target.value)}
                  className="modern-input min-h-10 w-full font-mono"
                />
                {manualInvalid && (
                  <p
                    role="alert"
                    data-testid="promotion-manual-period-invalid"
                    className="text-xs text-(--status-risk-text)"
                  >
                    Mã kỳ đối soát phải là UUID hợp lệ.
                  </p>
                )}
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

          <div className="space-y-3 border-b border-(--border-subtle) pb-4">
            <p className="font-semibold">Xác nhận phạm vi, bản nhập và quy tắc áp dụng</p>
            <dl className="grid grid-cols-1 gap-x-4 gap-y-2 rounded-lg border border-(--border-subtle) bg-(--bg-subtle) p-3 sm:grid-cols-2">
              <div>
                <dt className="text-xs text-(--text-secondary)">Kỳ đối soát đích</dt>
                <dd data-testid="promotion-summary-period" className="break-all font-medium">
                  {selectedPeriod ? (
                    <span>
                      {formatPeriodRange(selectedPeriod)} <span className="badge-ok">Đang mở</span>
                      <span className="mt-0.5 block font-mono text-xs text-(--text-secondary)">
                        {selectedPeriod.id}
                      </span>
                    </span>
                  ) : activePeriodId ? (
                    <span className="font-mono text-xs">{activePeriodId}</span>
                  ) : (
                    <span className="text-(--text-secondary)">Chưa chọn kỳ</span>
                  )}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-(--text-secondary)">Tài khoản hãng</dt>
                <dd
                  data-testid="promotion-summary-account"
                  className="break-all font-mono text-xs font-medium"
                >
                  {statement.carrier_account_id}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-(--text-secondary)">Bảng kê &amp; phiên bản</dt>
                <dd data-testid="promotion-summary-revision" className="tabular-nums font-medium">
                  Bản {statement.revision}
                  <span className="mt-0.5 block break-all font-mono text-xs font-normal text-(--text-secondary)">
                    {statement.id}
                  </span>
                </dd>
              </div>
              <div>
                <dt className="text-xs text-(--text-secondary)">
                  Quy mô &amp; tổng ròng dự kiến (VND)
                </dt>
                <dd data-testid="promotion-summary-totals" className="tabular-nums">
                  <span className="font-medium">
                    {statement.batches.length} lô · {statement.line_count} dòng
                  </span>
                  {statement.warning_line_count > 0 && (
                    <span> ({statement.warning_line_count} cảnh báo)</span>
                  )}
                  <span className="mt-0.5 block text-xs text-(--text-secondary)">
                    COD {formatBigIntVnd(net.totalCodVnd)} − Phí {formatBigIntVnd(net.totalFeeVnd)}{' '}
                    = Ròng{' '}
                    <strong className="text-(--text-primary)">
                      {formatBigIntVnd(net.totalNetVnd)}
                    </strong>
                  </span>
                </dd>
              </div>
            </dl>

            {net.negativeBatchRefs.length > 0 && (
              <div
                role="status"
                data-testid="promotion-negative-net-warning"
                className="flex items-start gap-2 rounded-lg border border-(--status-warn-border) bg-(--status-warn-bg) p-3 text-xs text-(--status-warn-text)"
              >
                <AlertTriangle aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
                <p>
                  Có lô có tổng phí lớn hơn COD (
                  <span className="font-mono">{net.negativeBatchRefs.join(', ')}</span>). Máy chủ từ
                  chối giá trị ròng âm (BATCH_NET_NEGATIVE) và sẽ không ghi lô nào.
                </p>
              </div>
            )}

            <div
              data-testid="promotion-options-summary"
              className="space-y-1.5 text-xs text-(--text-secondary)"
            >
              <p className="font-medium text-(--text-primary)">
                Tùy chọn &amp; quy tắc chuyển dữ liệu:
              </p>
              <ul className="list-disc space-y-1 pl-5">
                <li>
                  <strong className="text-(--text-primary)">Giao dịch toàn phần:</strong> Tạo lô đối
                  soát và dòng đối soát cho toàn bộ bảng kê; một lô xung đột sẽ hủy toàn bộ lượt
                  chuyển.
                </li>
                <li>
                  <strong className="text-(--text-primary)">
                    Thay thế bản cũ hơn (Supersede):
                  </strong>{' '}
                  Mã lô đã chuyển từ bản cũ hơn trong cùng kỳ mở sẽ được cập nhật dòng mới, số tiền
                  đối soát và tính lại trạng thái ngân hàng; dòng bản cũ vẫn được lưu làm bằng
                  chứng.
                </li>
                <li>
                  <strong className="text-(--text-primary)">Liên kết tệp gốc tự động:</strong> Máy
                  chủ tự gắn tệp gốc khớp SHA-256 (nếu có) và chỉ nhận trường{' '}
                  <code className="font-mono">period_id</code>.
                </li>
                <li>
                  <strong className="text-(--text-primary)">Chống trùng lặp:</strong> Gửi lại đúng
                  cùng bảng kê và cùng kỳ đối soát trả về kết quả đã lưu (HTTP 200), không ghi
                  trùng.
                </li>
              </ul>
            </div>

            <label className="flex items-start gap-3 pt-1">
              <input
                type="checkbox"
                data-testid="promotion-confirm-checkbox"
                className="mt-1 h-4 w-4 shrink-0"
                checked={isUnknownRetry || confirmed}
                disabled={
                  submitting || isUnknownRetry || promotionLocked || sessionReplaced || !periodReady
                }
                onChange={(event) => onConfirmChange(event.target.checked)}
              />
              <span>
                Tôi xác nhận chuyển <strong>Bảng kê bản {statement.revision}</strong> của tài khoản{' '}
                <code className="break-all font-mono text-xs">{statement.carrier_account_id}</code>{' '}
                vào kỳ đối soát <span className="font-medium">{periodDisplay}</span> theo đúng các
                quy tắc trên.
              </span>
            </label>

            {missingConfirm && !isUnknownRetry && (
              <p
                role="alert"
                data-testid="promotion-confirm-required"
                className="text-xs font-medium text-(--status-risk-text)"
              >
                Hãy đánh dấu ô xác nhận phạm vi và quy tắc trước khi gửi yêu cầu chuyển bảng kê.
              </p>
            )}
          </div>

          {promoteFailure && promotionOutcome && promotionOutcome.kind !== 'promoted' && (
            <div
              role="alert"
              data-testid={
                promotionOutcome.kind === 'conflict'
                  ? `promotion-conflict-${promotionOutcome.conflictCode}`
                  : `promotion-${promotionOutcome.kind}`
              }
              className={`space-y-1.5 rounded-lg border p-3 ${TONE_CLASS[promoteFailure.tone]}`}
            >
              <p className="font-semibold">{promoteFailure.title}</p>
              <p>{promoteFailure.detail}</p>
              <CorrelationId value={promotionOutcome.correlationId} />
              {promotionOutcome.kind === 'session' && (
                <div className="pt-1">
                  <Link href="/" className="btn-primary" onClick={onSignIn}>
                    Đăng nhập lại
                  </Link>
                </div>
              )}
              {promotionOutcome.kind === 'conflict' &&
                promotionOutcome.conflictCode === 'PERIOD_CLOSED' && (
                  <div className="pt-1">
                    <Link
                      href="/reconciliation/settlement-periods"
                      className="font-semibold underline"
                    >
                      Mở quản lý kỳ đối soát
                    </Link>
                  </div>
                )}
              {(promotionOutcome.kind === 'identity-mismatch' ||
                promotionOutcome.kind === 'unknown') && (
                <div className="pt-1">
                  <Link
                    href="/reconciliation/settlement-batches"
                    className="font-semibold underline"
                  >
                    Kiểm tra danh sách lô đối soát
                  </Link>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      <div className="flex shrink-0 flex-wrap justify-end gap-2 border-t border-(--border-subtle) bg-(--bg-card) px-5 py-3">
        <button
          type="button"
          data-testid="promotion-dialog-cancel"
          className="btn-secondary min-h-10"
          disabled={submitting}
          onClick={onClose}
        >
          Đóng
        </button>
        {isUnknownRetry && (
          <button
            type="button"
            data-testid="promotion-unknown-reset"
            className="btn-secondary min-h-10"
            disabled={submitting}
            onClick={onCancelUnknownRetry}
          >
            Hủy thử lại
          </button>
        )}
        {!promotionLocked && !sessionReplaced && promotionOutcome?.kind !== 'identity-mismatch' && (
          <button
            type="submit"
            data-testid="promotion-confirm-submit"
            className="btn-primary min-h-10"
            disabled={submitting || periodsLoading || !periodReady}
          >
            {submitting
              ? 'Đang chuyển đối soát…'
              : isUnknownRetry
                ? 'Kiểm tra lại cùng kỳ đã gửi'
                : 'Xác nhận chuyển thành lô đối soát'}
          </button>
        )}
      </div>
    </form>
  );
}

/** Modal `<Sheet>` wrapper for promoting one exact STAGED carrier statement revision. */
export function PromoteStatementDialog(props: PromoteStatementDialogProps) {
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open && !props.submitting) props.onClose();
      }}
      title={`Chuyển bảng kê bản ${props.statement.revision} thành lô đối soát`}
      variant="command"
    >
      <PromoteStatementDialogBody {...props} />
    </Sheet>
  );
}
