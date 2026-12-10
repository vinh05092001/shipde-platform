'use client';

import React from 'react';
import Link from 'next/link';
import { CheckCircle2, Lock, RefreshCw } from 'lucide-react';
import { EmptyState } from '@/components/ui/EmptyState';
import { TechnicalDetails } from '@/app/settings/users/TechnicalDetails';
import { CorrelationId } from '@/components/notifications/StatePanels';

const ACTION = 'btn-secondary';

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
    <section data-testid="users-forbidden-callout" role="alert">
      <div data-testid="users-forbidden-state" className="space-y-2">
        <div data-testid="users-list-forbidden" className="space-y-2">
          <EmptyState
            icon={Lock}
            title={heading}
            description="Liên hệ chủ cửa hàng để được cấp quyền xem danh sách nhân viên."
            action={
              <Link className={ACTION} href="/">
                Về tổng quan
              </Link>
            }
          >
            <SavedNote saved={saved} />
            {correlationId && (
              <TechnicalDetails>
                <CorrelationId value={correlationId} />
              </TechnicalDetails>
            )}
          </EmptyState>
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
    <section data-testid="users-error-banner" role="alert">
      <EmptyState icon={RefreshCw} title={title} description={detail}>
        <SavedNote saved={saved} />
        {correlationId && (
          <TechnicalDetails>
            <CorrelationId value={correlationId} />
          </TechnicalDetails>
        )}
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
          <button
            type="button"
            data-testid="users-retry-button"
            onClick={onRetry}
            className={ACTION}
          >
            <RefreshCw aria-hidden="true" className="h-4 w-4" />
            {saved ? 'Tải lại danh sách' : 'Thử lại'}
          </button>
        )}
      </EmptyState>
    </section>
  );
}
