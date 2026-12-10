import React from 'react';
import { CorrelationId } from './StatePanels';
import type { Outcome } from './useDeliveryRecovery';

export const STATE_LABELS: Record<string, string> = {
  PENDING: 'Đang chờ gửi',
  IN_FLIGHT: 'Đang gửi',
  SENT: 'Đã gửi',
  FAILED: 'Gửi lỗi',
  UNKNOWN: 'Chưa rõ kết quả gửi',
  DEAD_LETTER: 'Đã dừng gửi',
  NOT_CONFIGURED: 'Chưa cấu hình email',
  SKIPPED_NO_VERIFIED_EMAIL: 'Bỏ qua vì email chưa xác minh',
};

/** Reports only what the API answered. A released email is queued, not sent. */
export function RecoveryOutcome({ outcome }: { outcome: Outcome }) {
  if (outcome.kind === 'committed') {
    return (
      <div
        role="status"
        data-testid="outcome-committed"
        className="space-y-1 rounded-xl border border-(--status-ok-border) bg-(--status-ok-bg) p-4 text-sm"
      >
        <p className="font-semibold">Đã lưu cách xử lý</p>
        <p>
          {outcome.command.body.resolution === 'MARK_SENT'
            ? 'Email được ghi nhận là đã gửi. Hệ thống không gửi thêm email.'
            : `Email đã được xếp hàng cho lần thử ${outcome.attempts}. Chưa có xác nhận email đã gửi.`}
        </p>
      </div>
    );
  }

  const { error } = outcome;
  const stale = error.kind === 'conflict';
  return (
    <div
      role="alert"
      data-testid="outcome-rejected"
      className="space-y-1 rounded-xl border border-(--status-risk-border) bg-(--status-risk-bg) p-4 text-sm"
    >
      <p className="font-semibold">
        {stale ? 'Email đã thay đổi, máy chủ từ chối lệnh' : 'Máy chủ từ chối lệnh'}
      </p>
      <p>
        {stale
          ? 'Danh sách được tải lại và lệnh không tự gửi lại. Hãy kiểm tra trạng thái mới trước khi chọn lại cách xử lý.'
          : error.message}
      </p>
      {error.current && (
        <p>
          Trạng thái hiện tại:{' '}
          {Object.hasOwn(STATE_LABELS, error.current.state)
            ? STATE_LABELS[error.current.state]
            : 'Chưa rõ trạng thái'}
          {', lần thử '}
          {error.current.attempts}
          {error.current.submissionId && (
            <>
              , mã lần gửi{' '}
              <code className="font-mono break-all text-meta text-(--text-muted)">
                {error.current.submissionId}
              </code>
            </>
          )}
          .
        </p>
      )}
      <CorrelationId value={error.correlationId} />
    </div>
  );
}
