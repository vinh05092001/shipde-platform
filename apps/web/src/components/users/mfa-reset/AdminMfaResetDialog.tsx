'use client';

import React, { useState } from 'react';
import { Sheet } from '@/components/ui/sheet';
import { CorrelationId } from '@/components/notifications/StatePanels';
import type { MfaResetError, MfaResetFailure } from './mfa-reset-api';
import { REASON_MAX_CODE_POINTS, reasonProblem } from './mfa-reset-command';
import type { AdminMfaReset } from './useAdminMfaReset';

/** Our own copy per failure kind; server messages are never shown. */
export const FAILURE_TEXT: Record<MfaResetFailure, string> = {
  unauthenticated: 'Phiên đăng nhập đã hết hạn.',
  forbidden: 'Bạn không có quyền đặt lại MFA cho người dùng này (403). Chưa có thay đổi nào.',
  fresh_mfa_required:
    'Thao tác này cần phiên đăng nhập đã xác thực hai yếu tố (403). Hãy đăng nhập lại với mã MFA. Chưa có thay đổi nào.',
  not_found: 'Không tìm thấy người dùng này trong cửa hàng (404). Chưa có thay đổi nào.',
  rejected:
    'Không đặt lại được: người dùng này có thể chưa bật xác thực hai yếu tố. Chưa có thay đổi nào.',
  conflict: 'Mã yêu cầu đã dùng cho một yêu cầu khác (409). Chưa có thay đổi nào, hãy gửi lại.',
  unavailable: 'Chưa nhận được kết quả từ máy chủ.',
};

const REASON_TEXT = {
  empty: 'Hãy nhập lý do đặt lại.',
  too_long: `Lý do tối đa ${REASON_MAX_CODE_POINTS} ký tự.`,
};

function ErrorNote({ error }: { error: MfaResetError }) {
  return (
    <div
      role="alert"
      data-testid="mfa-reset-error"
      className="space-y-1 rounded-lg border border-(--status-risk-border) bg-(--status-risk-bg) p-3 text-(--status-risk-text)"
    >
      <p>{FAILURE_TEXT[error.kind]}</p>
      <CorrelationId value={error.correlationId} />
    </div>
  );
}

/** Mount with `key={target.id}` so each user starts with an empty form. */
export function AdminMfaResetDialog({ reset }: { reset: AdminMfaReset }) {
  const { target, tracked, locked } = reset;
  const [reason, setReason] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  if (!target) return null;

  const frozen = tracked?.command ?? null;
  const sending = tracked?.sending ?? false;
  const editable = !frozen && !sending && !locked;

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (sending || locked) return;
    if (frozen) {
      reset.retry();
      return;
    }
    const invalid = reasonProblem(reason);
    if (invalid || !confirmed) {
      setProblem(invalid ? REASON_TEXT[invalid] : 'Hãy xác nhận bạn đã hiểu hậu quả.');
      return;
    }
    setProblem(null);
    reset.submit(reason);
  };

  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) reset.close();
      }}
      title="Đặt lại xác thực hai yếu tố"
      variant="command"
    >
      <form onSubmit={submit} className="space-y-4 p-4 text-sm" noValidate>
        <p>
          Người dùng: <strong className="break-words">{target.name}</strong>
        </p>
        <p className="text-(--text-secondary)">
          Ứng dụng xác thực và mã khôi phục hiện tại của người này sẽ hết hiệu lực. Mọi phiên đăng
          nhập của họ bị đăng xuất và họ phải thiết lập lại MFA ở lần đăng nhập tới.
        </p>
        <fieldset disabled={!editable} className="space-y-3">
          <label className="block space-y-1">
            <span className="font-semibold">Lý do đặt lại</span>
            <input
              className="modern-input w-full"
              data-testid="mfa-reset-reason"
              value={frozen ? frozen.reason : reason}
              maxLength={REASON_MAX_CODE_POINTS * 2}
              onChange={(event) => setReason(event.target.value)}
            />
          </label>
          <label className="flex items-start gap-3">
            <input
              type="checkbox"
              className="mt-1 h-4 w-4 shrink-0"
              data-testid="mfa-reset-confirm"
              checked={!!frozen || confirmed}
              onChange={(event) => setConfirmed(event.target.checked)}
            />
            Tôi đã xác minh danh tính người dùng và hiểu họ sẽ bị đăng xuất khỏi mọi thiết bị.
          </label>
        </fieldset>
        {problem && editable && (
          <p role="alert" className="text-(--status-risk-text)">
            {problem}
          </p>
        )}
        {locked && <ErrorNote error={locked} />}
        {!locked && tracked?.error && !tracked.uncertain && <ErrorNote error={tracked.error} />}
        {tracked?.uncertain && !sending && (
          <div
            role="alert"
            data-testid="mfa-reset-uncertain"
            className="space-y-1 rounded-lg border border-(--status-warn-border) bg-(--status-warn-bg) p-3"
          >
            <p className="font-semibold">Chưa rõ MFA đã được đặt lại hay chưa</p>
            <p>
              Yêu cầu có thể đã được lưu. Nút bên dưới gửi lại đúng yêu cầu này với cùng mã, nên
              không đặt lại hai lần.
            </p>
            <CorrelationId value={tracked.error?.correlationId ?? null} />
          </div>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className="btn-secondary" onClick={reset.close}>
            Đóng
          </button>
          <button
            type="submit"
            className="btn-danger"
            data-testid="mfa-reset-submit"
            disabled={!!locked}
            aria-disabled={sending}
          >
            {sending ? 'Đang đặt lại…' : frozen ? 'Gửi lại đúng yêu cầu này' : 'Đặt lại MFA'}
          </button>
        </div>
      </form>
    </Sheet>
  );
}
