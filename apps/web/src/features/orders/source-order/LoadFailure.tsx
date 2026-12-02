import React from 'react';
import type { OrderRequestError } from './api';

interface Props {
  failure: OrderRequestError;
  /** Permission named in the forbidden state. */
  permission: string;
  notFound: string;
  onRetry: () => void;
}

/** Forbidden, not-found and failed reads each say what happened and what to do next. */
export function LoadFailure({ failure, permission, notFound, onRetry }: Props) {
  const forbidden = failure.status === 403;
  const message = forbidden
    ? `Bạn cần quyền ${permission}. Liên hệ chủ shop để được cấp quyền.`
    : failure.status === 401
      ? 'Phiên đăng nhập đã hết hạn. Đăng nhập lại để tiếp tục.'
      : failure.status === 404
        ? notFound
        : 'Không tải được dữ liệu. Chưa có gì thay đổi; bấm Thử lại.';
  return (
    <div
      role="alert"
      data-testid={forbidden ? 'order-forbidden' : 'order-load-error'}
      className="max-w-4xl border border-[var(--border-strong)] rounded-md p-4 text-sm flex flex-col gap-2"
    >
      <p className="text-[var(--text-primary)]">{message}</p>
      {failure.correlationId && (
        <p className="text-xs text-[var(--text-muted)]">
          Mã tra cứu: <span className="font-mono">{failure.correlationId}</span>
        </p>
      )}
      {!forbidden && failure.status !== 401 && (
        <button type="button" className="btn-secondary self-start" onClick={onRetry}>
          Thử lại
        </button>
      )}
    </div>
  );
}
