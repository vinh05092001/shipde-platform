import React from 'react';
import { AlertTriangle } from 'lucide-react';
import { TechnicalDetails } from '@/components/notifications/StatePanels';
import { summarizeStatementNetVnd } from './promotion-decode';
import { formatBigIntVnd, formatPeriodRange } from './promotion-labels';
import type { PromoteStatementDialogProps } from './PromoteStatementDialog';

export function PromotionConfirmation({
  statement,
  accountLabel,
  selectedPeriod,
  activePeriodId,
  confirmed,
  missingConfirm,
  submitting,
  promotionLocked,
  periodReady,
  onConfirmChange,
  sessionReplaced,
  isUnknownRetry,
}: Pick<
  PromoteStatementDialogProps,
  | 'statement'
  | 'accountLabel'
  | 'selectedPeriod'
  | 'activePeriodId'
  | 'confirmed'
  | 'missingConfirm'
  | 'submitting'
  | 'promotionLocked'
  | 'periodReady'
  | 'onConfirmChange'
> & {
  isUnknownRetry: boolean;
  sessionReplaced: boolean;
}) {
  const net = summarizeStatementNetVnd(statement.batches);
  return (
    <div className="space-y-3 border-b border-(--border-subtle) pb-4">
      <p className="font-semibold">Xác nhận phạm vi, bản nhập và quy tắc áp dụng</p>
      <dl className="grid grid-cols-1 gap-x-4 gap-y-2 rounded-lg border border-(--border-subtle) bg-(--bg-subtle) p-3 sm:grid-cols-2">
        <div>
          <dt className="text-xs text-(--text-secondary)">Kỳ đối soát đích</dt>
          <dd data-testid="promotion-summary-period" className="break-all font-medium">
            {selectedPeriod ? (
              <span>
                {formatPeriodRange(selectedPeriod)} <span className="badge-ok">Đang mở</span>
              </span>
            ) : activePeriodId ? (
              <span>Kỳ đối soát đã nhập</span>
            ) : (
              <span className="text-(--text-secondary)">Chưa chọn kỳ</span>
            )}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-(--text-secondary)">Tài khoản hãng</dt>
          <dd data-testid="promotion-summary-account" className="wrap-anywhere font-medium">
            {accountLabel ?? 'Chưa có tên tài khoản'}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-(--text-secondary)">Bảng kê &amp; phiên bản</dt>
          <dd data-testid="promotion-summary-revision" className="wrap-anywhere font-medium">
            Bản {statement.revision} · {statement.file_name}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-(--text-secondary)">Quy mô &amp; tổng ròng dự kiến (VND)</dt>
          <dd data-testid="promotion-summary-totals" className="tabular-nums">
            <span className="font-medium">
              {statement.batches.length} lô · {statement.line_count} dòng
            </span>
            {statement.warning_line_count > 0 && (
              <span> ({statement.warning_line_count} cảnh báo)</span>
            )}
            <span className="mt-0.5 block text-xs text-(--text-secondary)">
              COD {formatBigIntVnd(net.totalCodVnd)} − Phí {formatBigIntVnd(net.totalFeeVnd)} = Ròng{' '}
              <strong className="text-(--text-primary)">{formatBigIntVnd(net.totalNetVnd)}</strong>
            </span>
          </dd>
        </div>
      </dl>
      <div data-testid="promotion-summary-technical">
        <TechnicalDetails>
          <p>
            Mã tài khoản hãng: <code className="break-all">{statement.carrier_account_id}</code>
          </p>
          <p>
            Mã bảng kê: <code className="break-all">{statement.id}</code>
          </p>
          {activePeriodId && (
            <p>
              Mã kỳ: <code className="break-all">{activePeriodId}</code>
            </p>
          )}
        </TechnicalDetails>
      </div>

      {net.negativeBatchRefs.length > 0 && (
        <div
          role="status"
          data-testid="promotion-negative-net-warning"
          className="flex items-start gap-2 rounded-lg border border-(--status-warn-border) bg-(--status-warn-bg) p-3 text-xs text-(--status-warn-text)"
        >
          <AlertTriangle aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
          <p>
            Có lô có tổng phí lớn hơn COD (
            <span className="font-mono">{net.negativeBatchRefs.join(', ')}</span>). Máy chủ từ chối
            giá trị ròng âm và sẽ không ghi lô nào.
          </p>
        </div>
      )}

      <div
        data-testid="promotion-options-summary"
        className="space-y-1.5 text-xs text-(--text-secondary)"
      >
        <p className="font-medium text-(--text-primary)">Tùy chọn &amp; quy tắc chuyển dữ liệu:</p>
        <ul className="list-disc space-y-1 pl-5">
          <li>
            <strong className="text-(--text-primary)">Giao dịch toàn phần:</strong> Tạo lô đối soát
            và dòng đối soát cho toàn bộ bảng kê; một lô xung đột sẽ hủy toàn bộ lượt chuyển.
          </li>
          <li>
            <strong className="text-(--text-primary)">Thay thế bản cũ hơn:</strong> Mã lô đã chuyển
            từ bản cũ hơn trong cùng kỳ mở sẽ được cập nhật dòng mới, số tiền đối soát và tính lại
            trạng thái ngân hàng; dòng bản cũ vẫn được lưu làm bằng chứng.
          </li>
          <li>
            <strong className="text-(--text-primary)">Liên kết tệp gốc tự động:</strong> Máy chủ tự
            gắn tệp gốc có mã kiểm tra trùng khớp (nếu có). Bạn chỉ cần chọn hoặc nhập mã kỳ đối
            soát.
          </li>
          <li>
            <strong className="text-(--text-primary)">Chống trùng lặp:</strong> Gửi lại đúng cùng
            bảng kê và cùng kỳ đối soát trả về kết quả đã lưu, không ghi trùng.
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
          Tôi xác nhận chuyển <strong>Bảng kê bản {statement.revision}</strong> vào kỳ đối soát đã
          chọn theo tài khoản, số tiền và quy tắc nêu trên.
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
  );
}
