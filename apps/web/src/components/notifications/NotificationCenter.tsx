'use client';

import React, { useEffect, useRef } from 'react';
import { NotificationEventType, type NotificationItemDto } from '@shipde/contracts';
import { EmptyState } from '@/components/ui/OperationalComponents';
import { useAuth } from '@/context/AuthContext';
import type { NotificationFilters } from './notifications-api';
import { NotificationRow, SEVERITY } from './NotificationRow';
import {
  CorrelationId,
  EmailUnusableNotice,
  ErrorPanel,
  ForbiddenPanel,
  LoadingPanel,
  SignInPanel,
} from './StatePanels';
import { NO_FILTERS, useNotificationCenter } from './useNotificationCenter';

/** Only categories with a live producer are offered (D2). */
const LIVE_CATEGORIES: { value: NotificationItemDto['event_type']; label: string }[] = [
  { value: NotificationEventType.EVT_COM_09_01, label: 'Bảo mật/tài khoản' },
];

function Filters({
  value,
  onChange,
}: {
  value: NotificationFilters;
  onChange: (next: NotificationFilters) => void;
}) {
  return (
    <fieldset className="modern-card flex flex-col gap-3 p-4 sm:flex-row sm:items-end">
      <legend className="sr-only">Lọc thông báo</legend>
      <label className="flex min-h-10 items-center gap-2 text-sm">
        <input
          type="checkbox"
          className="h-4 w-4"
          checked={value.unreadOnly}
          onChange={(event) => onChange({ ...value, unreadOnly: event.target.checked })}
        />
        Chỉ chưa đọc
      </label>
      <label className="flex-1 text-sm">
        Mức độ
        <select
          className="modern-input"
          value={value.severity}
          onChange={(event) =>
            onChange({ ...value, severity: event.target.value as NotificationFilters['severity'] })
          }
        >
          <option value="">Tất cả</option>
          {Object.entries(SEVERITY).map(([severity, { label }]) => (
            <option key={severity} value={severity}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <label className="flex-1 text-sm">
        Nhóm sự kiện
        <select
          className="modern-input"
          value={value.eventType}
          onChange={(event) =>
            onChange({
              ...value,
              eventType: event.target.value as NotificationFilters['eventType'],
            })
          }
        >
          <option value="">Tất cả</option>
          {LIVE_CATEGORIES.map((category) => (
            <option key={category.value} value={category.value}>
              {category.label}
            </option>
          ))}
        </select>
      </label>
    </fieldset>
  );
}

function CenterContent({ token, onSignIn }: { token: string; onSignIn: () => void }) {
  const center = useNotificationCenter(token);
  const { current, denied, filters, busy } = center;
  const heading = useRef<HTMLParagraphElement>(null);
  const list = useRef<HTMLUListElement>(null);
  // "Tải thêm" disappears after the last page. If it still had focus, that focus is lost
  // with it, so it moves to the list. Focus the user moved elsewhere stays where it is.
  const pagingFocus = useRef(false);
  const nextCursor = current?.nextCursor;
  useEffect(() => {
    if (!pagingFocus.current || busy === 'load-more') return;
    pagingFocus.current = false;
    const lost = document.activeElement === null || document.activeElement === document.body;
    if (!nextCursor && lost) list.current?.focus();
  }, [busy, nextCursor]);

  if (denied?.kind === 'unauthenticated') return <SignInPanel onSignIn={onSignIn} />;
  if (denied) {
    return (
      <ForbiddenPanel
        message={denied.message}
        correlationId={denied.correlationId}
        links={[
          { href: '/settings/security', label: 'Kiểm tra bảo mật tài khoản' },
          { href: '/', label: 'Về trang chính' },
        ]}
        onRetry={center.retry}
      />
    );
  }

  const filtered = filters.unreadOnly || filters.severity !== '' || filters.eventType !== '';
  return (
    <div className="space-y-4" aria-busy={center.refreshing}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        {/* Focus moves here when the button just used is no longer on the page. */}
        <p ref={heading} tabIndex={-1} className="text-sm font-semibold" data-testid="unread-count">
          {current && !current.error
            ? current.unreadCount === null
              ? 'Chưa tải được số thông báo chưa đọc'
              : `${current.unreadCount} thông báo chưa đọc`
            : 'Số thông báo chưa đọc: đang chờ dữ liệu'}
        </p>
        <button
          type="button"
          className="btn-secondary"
          disabled={!current?.unreadCount}
          aria-disabled={busy !== null}
          onClick={() => {
            heading.current?.focus();
            void center.markAllRead();
          }}
        >
          {busy === 'read-all' ? 'Đang lưu…' : 'Đánh dấu tất cả đã đọc'}
        </button>
      </div>
      <Filters value={filters} onChange={center.setFilters} />
      <p role="status" aria-live="polite" className="sr-only">
        {center.announcement}
      </p>
      {center.actionError && (
        <div
          role="alert"
          data-testid="action-error"
          className="space-y-2 rounded-xl border border-(--status-risk-border) bg-(--status-risk-bg) p-4 text-sm"
        >
          <p className="font-semibold">Chưa xác nhận được thao tác vừa rồi</p>
          <p>{center.actionError.message} Tải lại để xem trạng thái mới nhất trên máy chủ.</p>
          <CorrelationId value={center.actionError.correlationId} />
          <button type="button" className="btn-secondary" onClick={center.retry}>
            Tải lại
          </button>
        </div>
      )}
      {!current ? (
        <LoadingPanel label="Đang tải thông báo" />
      ) : current.error ? (
        <ErrorPanel
          title="Không tải được thông báo"
          error={current.error}
          busy={center.refreshing}
          onRetry={center.retry}
        />
      ) : (
        <>
          {current.profile === null && (
            <p
              role="status"
              data-testid="profile-partial"
              className="rounded-xl border border-(--status-warn-border) bg-(--status-warn-bg) p-4 text-sm"
            >
              Chưa tải được hồ sơ, nên giờ được hiển thị theo UTC và chưa biết email của bạn có dùng
              được không.
            </p>
          )}
          {current.profile?.email_usable === false && <EmailUnusableNotice />}
          {current.items.length === 0 ? (
            filtered ? (
              <EmptyState
                title="Không có thông báo nào khớp bộ lọc"
                description="Hãy xóa bộ lọc để xem các thông báo khác."
                actionLabel="Xóa bộ lọc"
                onAction={() => {
                  heading.current?.focus();
                  center.setFilters(NO_FILTERS);
                }}
              />
            ) : (
              <EmptyState
                title="Bạn chưa có thông báo nào"
                description="Danh sách đã tải xong. Thông báo mới gửi cho bạn sẽ xuất hiện tại đây."
              />
            )
          ) : (
            <ul ref={list} tabIndex={-1} className="space-y-3" aria-label="Danh sách thông báo">
              {current.items.map((item) => (
                <NotificationRow
                  key={item.id}
                  item={item}
                  timezone={current.profile?.timezone ?? null}
                  busy={busy !== null}
                  onMarkRead={(id) => {
                    heading.current?.focus();
                    void center.markRead(id);
                  }}
                />
              ))}
            </ul>
          )}
          {current.nextCursor && (
            <button
              type="button"
              className="btn-secondary"
              aria-disabled={busy !== null}
              onClick={() => {
                pagingFocus.current = true;
                void center.loadMore();
              }}
            >
              {busy === 'load-more' ? 'Đang tải…' : 'Tải thêm'}
            </button>
          )}
        </>
      )}
    </div>
  );
}

export function NotificationCenter() {
  const { token, isHydrating, isMfaSetupPending, logout } = useAuth();
  if (isHydrating) return <LoadingPanel label="Đang kiểm tra phiên đăng nhập" />;
  if (isMfaSetupPending) {
    return (
      <ForbiddenPanel
        message="Tài khoản cần thiết lập MFA trước khi truy cập"
        links={[{ href: '/settings/security', label: 'Thiết lập ngay' }]}
      />
    );
  }
  if (!token) return <SignInPanel />;
  return <CenterContent key={token} token={token} onSignIn={logout} />;
}
