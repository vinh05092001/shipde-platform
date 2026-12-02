import Link from 'next/link';
import React from 'react';

/** Shown once the session has ended; typed text stays on screen but nothing is sent. */
export function SignedOutNotice({ action }: { action: string }) {
  return (
    <div
      role="alert"
      data-testid="support-signed-out"
      className="max-w-3xl space-y-2 rounded-lg border border-[var(--status-warn-border)] bg-[var(--status-warn-bg)] p-3 text-sm text-[var(--status-warn-text)]"
    >
      <p>Phiên đăng nhập đã hết hạn hoặc bạn chưa đăng nhập. Đăng nhập lại để {action}.</p>
      <Link className="btn-secondary" href="/">
        Đăng nhập
      </Link>
    </div>
  );
}
