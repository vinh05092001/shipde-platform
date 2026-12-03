'use client';

import React, { useEffect, useId, useRef } from 'react';
import Link from 'next/link';
import { AlertTriangle, History, Lock, X } from 'lucide-react';
import { CorrelationId } from '@/components/notifications/StatePanels';
import { ActivityEntry } from './ActivityEntry';
import type { BranchActivityError } from './api';
import { useBranchActivity } from './useBranchActivity';

export interface BranchActivityPanelProps {
  /** Stored session token; null when signed out (the panel then asks to sign in). */
  token: string | null;
  branch: { id: string; name: string };
  /** Move focus to the heading on mount: true when the reader opened it, false on a refresh. */
  autoFocus: boolean;
  onClose: () => void;
  /** Clears the stored session before the reader signs in again. */
  onSignIn: () => void;
}

function Denied({
  error,
  onClose,
  onSignIn,
}: {
  error: BranchActivityError;
  onClose: () => void;
  onSignIn: () => void;
}) {
  if (error.kind === 'session') {
    return (
      <div role="alert" data-testid="activity-session" className="space-y-2">
        <p className="flex items-center gap-2 font-semibold">
          <Lock aria-hidden="true" className="h-4 w-4 text-(--status-warn-text)" />
          Phiên đăng nhập không còn hiệu lực
        </p>
        <p className="text-sm text-(--text-secondary)">
          Lịch sử hoạt động đã được ẩn. Hãy đăng nhập lại để xem tiếp.
        </p>
        <Link href="/" className="btn-primary" onClick={onSignIn}>
          Đăng nhập lại
        </Link>
      </div>
    );
  }
  const notFound = error.kind === 'not_found';
  return (
    <div role="alert" data-testid={`activity-${error.kind}`} className="space-y-2">
      <p className="flex items-center gap-2 font-semibold">
        <Lock aria-hidden="true" className="h-4 w-4 text-(--status-warn-text)" />
        {notFound ? 'Không tìm thấy chi nhánh' : 'Bạn không có quyền xem lịch sử chi nhánh này'}
      </p>
      <p className="text-sm text-(--text-secondary)">
        {notFound
          ? 'Chi nhánh không còn trong cửa hàng hiện tại. Lịch sử đã được ẩn.'
          : 'Cần quyền xem chi nhánh, phạm vi chi nhánh và quyền xem nhật ký (audit:view). Lịch sử đã được ẩn.'}
      </p>
      <CorrelationId value={error.correlationId} />
      <button type="button" className="btn-secondary" onClick={onClose}>
        Quay lại danh sách chi nhánh
      </button>
    </div>
  );
}

function Failure({ error, onRetry }: { error: BranchActivityError; onRetry: () => void }) {
  return (
    <div role="alert" data-testid="activity-error" className="space-y-2">
      <p className="flex items-center gap-2 font-semibold">
        <AlertTriangle aria-hidden="true" className="h-4 w-4 text-(--status-risk-text)" />
        Không tải được lịch sử hoạt động
      </p>
      <p className="text-sm text-(--text-secondary)">
        Máy chủ chưa trả lời được. Dữ liệu chi nhánh không thay đổi.
      </p>
      <CorrelationId value={error.correlationId} />
      <button type="button" className="btn-secondary" onClick={onRetry}>
        Thử lại
      </button>
    </div>
  );
}

/** "Lịch sử hoạt động" of one branch (FEAT-COM-07 Slice B), read from the A1 activity API. */
export function BranchActivityPanel({
  token,
  branch,
  autoFocus,
  onClose,
  onSignIn,
}: BranchActivityPanelProps) {
  const { view, retry, loadMore } = useBranchActivity(token, branch.id);
  const headingId = useId();
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    if (autoFocus) heading.current?.focus();
  }, [autoFocus]);

  const denied =
    view.error && view.error.kind !== 'unavailable' && view.error.kind !== 'invalid_page';
  let body: React.ReactNode;
  if (view.error && denied) {
    body = <Denied error={view.error} onClose={onClose} onSignIn={onSignIn} />;
  } else if (view.error) {
    body = <Failure error={view.error} onRetry={retry} />;
  } else if (!view.items) {
    body = (
      <div role="status" data-testid="activity-loading" className="space-y-3">
        <span className="sr-only">Đang tải lịch sử hoạt động…</span>
        {[0, 1, 2].map((row) => (
          <div
            key={row}
            aria-hidden="true"
            className="h-12 animate-pulse rounded-lg bg-(--bg-subtle)"
          />
        ))}
      </div>
    );
  } else if (view.items.length === 0) {
    body = (
      <p data-testid="activity-empty" className="text-sm text-(--text-secondary)">
        Chưa có hoạt động nào được ghi nhận cho chi nhánh này. Các lần tạo, cập nhật, kích hoạt và
        tạm ngưng sẽ xuất hiện tại đây.
      </p>
    );
  } else {
    body = (
      <>
        <ol
          aria-label="Các hoạt động, mới nhất trước"
          className="divide-y divide-(--border-subtle)"
        >
          {view.items.map((item) => (
            <ActivityEntry key={item.id} item={item} />
          ))}
        </ol>
        {view.moreError && (
          <div
            role="alert"
            data-testid="activity-more-error"
            className="space-y-2 border-t border-(--border-subtle) pt-3"
          >
            <p className="text-sm">
              Không tải thêm được hoạt động. Các hoạt động đã hiển thị vẫn giữ nguyên.
            </p>
            <CorrelationId value={view.moreError.correlationId} />
          </div>
        )}
        {view.nextCursor && (
          <button
            type="button"
            className="btn-secondary"
            disabled={view.loadingMore}
            onClick={loadMore}
          >
            {view.loadingMore ? 'Đang tải…' : view.moreError ? 'Thử tải thêm lại' : 'Tải thêm'}
          </button>
        )}
        <CorrelationId value={view.correlationId} />
      </>
    );
  }

  return (
    <section
      aria-labelledby={headingId}
      data-testid="branch-activity-panel"
      className="modern-card space-y-4 p-5"
    >
      <div className="flex items-start justify-between gap-3">
        <h2
          id={headingId}
          ref={heading}
          tabIndex={-1}
          className="flex items-center gap-2 text-base font-semibold text-(--text-primary)"
        >
          <History aria-hidden="true" className="h-4 w-4 text-(--text-secondary)" />
          Lịch sử hoạt động · {branch.name}
        </h2>
        <button type="button" className="btn-secondary" onClick={onClose}>
          <X aria-hidden="true" className="h-4 w-4" />
          Đóng lịch sử
        </button>
      </div>
      {view.restarted && view.items && (
        <p role="status" className="text-sm text-(--status-warn-text)">
          Vị trí tải thêm không còn hợp lệ, lịch sử đã được tải lại từ hoạt động mới nhất.
        </p>
      )}
      {body}
    </section>
  );
}
