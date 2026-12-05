'use client';

import React from 'react';
import Link from 'next/link';
import { CheckCircle2, Lock, RefreshCw } from 'lucide-react';
import { CorrelationId } from '@/components/notifications/StatePanels';

const PANEL = 'rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 space-y-3';
const ACTION =
  'inline-flex min-h-10 items-center gap-2 rounded-lg bg-[var(--primary)] px-4 text-sm font-semibold text-white hover:bg-[var(--primary-hover)] focus:outline-none focus:ring-2 focus:ring-[var(--primary)] focus:ring-offset-2';

function SavedNote({ saved }: { saved: boolean }) {
  if (!saved) return null;
  return (
    <p
      data-testid="users-list-saved"
      className="flex items-center gap-2 text-sm font-semibold text-[var(--text-primary)]"
    >
      <CheckCircle2 aria-hidden="true" className="h-4 w-4 shrink-0" />
      <span>Thay đổi người dùng đã được lưu.</span>
    </p>
  );
}

/** Dedicated runtime 403 panel for GET /api/v1/users (locks further list reads until remount). */
export function UserListForbiddenPanel({
  heading,
  correlationId,
  saved,
}: {
  heading: string;
  correlationId: string | null;
  saved: boolean;
}) {
  return (
    <section data-testid="users-forbidden-callout" role="alert" className={PANEL}>
      <div data-testid="users-forbidden-state" className="space-y-2">
        <div data-testid="users-list-forbidden" className="space-y-2">
          <h3 className="flex items-center gap-2 text-sm font-semibold text-[var(--text-primary)]">
            <Lock aria-hidden="true" className="h-4 w-4 shrink-0" />
            <span>{heading}</span>
          </h3>
          <SavedNote saved={saved} />
          <p className="text-sm text-[var(--text-secondary)]">
            {saved
              ? 'Tài khoản của bạn không có quyền xem danh sách người dùng (yêu cầu quyền iam:manage_users). Liên hệ chủ cửa hàng để được cấp quyền.'
              : 'Tài khoản của bạn không có quyền xem danh sách người dùng (yêu cầu quyền iam:manage_users). Không có dữ liệu nào bị thay đổi.'}
          </p>
          <CorrelationId value={correlationId} />
        </div>
      </div>
    </section>
  );
}

/** Runtime error / expired-session / switched-session panel for GET /api/v1/users. */
export function UserListErrorPanel({
  reason,
  correlationId,
  saved,
  onRetry,
  onSignOut,
}: {
  reason: 'session' | 'switched' | 'unavailable';
  correlationId: string | null;
  saved: boolean;
  onRetry: () => void;
  onSignOut: () => void;
}) {
  const session = reason === 'session';
  const switched = reason === 'switched';
  const unchanged = saved ? '' : ' Không có dữ liệu nào bị thay đổi.';
  const title = session
    ? 'Phiên đăng nhập đã hết hạn'
    : switched
      ? 'Tài khoản đã thay đổi ở tab khác'
      : 'Không tải được danh sách người dùng';
  const detail = session
    ? saved
      ? 'Đăng nhập lại rồi mở lại trang này để xem danh sách mới nhất.'
      : `Đăng nhập lại rồi mở lại trang này.${unchanged}`
    : switched
      ? `Tải lại trang để tiếp tục với tài khoản đang đăng nhập.${unchanged}`
      : saved
        ? 'Chưa tải lại được danh sách người dùng sau thay đổi. Kiểm tra kết nối rồi tải lại danh sách.'
        : 'Danh sách người dùng không bị thay đổi. Kiểm tra kết nối rồi thử lại.';

  return (
    <section data-testid="users-error-banner" role="alert" className={PANEL}>
      <h3 className="text-sm font-semibold text-[var(--text-primary)]">{title}</h3>
      <SavedNote saved={saved} />
      <p className="text-sm text-[var(--text-secondary)]">{detail}</p>
      <CorrelationId value={correlationId} />
      {session ? (
        <Link href="/" data-testid="users-list-sign-in" onClick={onSignOut} className={ACTION}>
          Đăng nhập lại
        </Link>
      ) : switched ? (
        <a href="" data-testid="users-list-reload-page" className={ACTION}>
          <RefreshCw aria-hidden="true" className="h-4 w-4" />
          Tải lại trang
        </a>
      ) : (
        <button type="button" data-testid="users-retry-button" onClick={onRetry} className={ACTION}>
          <RefreshCw aria-hidden="true" className="h-4 w-4" />
          {saved ? 'Tải lại danh sách' : 'Thử lại'}
        </button>
      )}
    </section>
  );
}
