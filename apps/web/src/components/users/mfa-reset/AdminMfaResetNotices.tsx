'use client';

import React from 'react';
import Link from 'next/link';
import { CorrelationId } from '@/components/notifications/StatePanels';
import { FAILURE_TEXT } from './AdminMfaResetDialog';
import type { AdminMfaReset } from './useAdminMfaReset';

/** Outcomes that outlive the dialog: sign-in after a 401, the 403 lock and the committed reset. */
export function AdminMfaResetNotices({ reset }: { reset: AdminMfaReset }) {
  if (reset.signedOut) {
    return (
      <section
        role="alert"
        data-testid="mfa-reset-signed-out"
        className="modern-card space-y-2 p-4 text-sm"
      >
        <p className="font-semibold">Phiên đăng nhập đã hết hạn</p>
        <p className="text-(--text-secondary)">
          Hãy đăng nhập lại rồi kiểm tra trạng thái MFA của người dùng trước khi thử lại.
        </p>
        <Link href="/" className="btn-primary">
          Đăng nhập
        </Link>
      </section>
    );
  }
  return (
    <>
      {reset.locked && (
        <section
          role="alert"
          data-testid="mfa-reset-locked"
          className="space-y-1 rounded-lg border border-(--status-warn-border) bg-(--status-warn-bg) p-3 text-sm"
        >
          <p>{FAILURE_TEXT[reset.locked.kind]}</p>
          <p className="text-(--text-secondary)">Nút đặt lại MFA đã bị khóa trong phiên này.</p>
          <CorrelationId value={reset.locked.correlationId} />
        </section>
      )}
      {reset.done && (
        <section
          role="status"
          data-testid="mfa-reset-done"
          className="flex flex-wrap items-start justify-between gap-2 rounded-lg border border-(--status-ok-border) bg-(--status-ok-bg) p-3 text-sm text-(--status-ok-text)"
        >
          <div className="space-y-1">
            <p>
              Đã đặt lại xác thực hai yếu tố cho{' '}
              <strong className="break-words">{reset.done.target.name}</strong>. Đã đăng xuất{' '}
              <span className="tabular-nums">{reset.done.revokedSessions}</span> phiên; người này
              phải thiết lập lại MFA ở lần đăng nhập tới.
            </p>
            <CorrelationId value={reset.done.correlationId} />
          </div>
          <button type="button" className="btn-secondary" onClick={reset.dismissDone}>
            Đã hiểu
          </button>
        </section>
      )}
    </>
  );
}
