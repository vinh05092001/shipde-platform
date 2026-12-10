import React from 'react';
import { EmptyState } from '@/components/ui/EmptyState';
import type { OrderRequestError } from './api';
import { LookupId } from './SubmitFeedback';

interface Props {
  failure: OrderRequestError;
  /** Permission named in the forbidden state. */
  permission: string;
  notFound: string;
  onRetry: () => void;
  design?: 'empty-state';
}

/** Forbidden, not-found and failed reads each say what happened and what to do next. */
export function LoadFailure({ failure, permission, notFound, onRetry, design }: Props) {
  const forbidden = failure.status === 403;
  const message = forbidden
    ? `Bạn cần quyền ${permission}. Liên hệ chủ shop để được cấp quyền.`
    : failure.status === 401
      ? 'Phiên đăng nhập đã hết hạn. Đăng nhập lại để tiếp tục.'
      : failure.status === 404
        ? notFound
        : 'Không tải được dữ liệu. Chưa có gì thay đổi; bấm Thử lại.';
  if (design === 'empty-state') {
    return (
      <div
        role={forbidden ? 'alert' : undefined}
        data-testid={forbidden ? 'order-forbidden' : 'order-load-error'}
        className="max-w-4xl"
      >
        <EmptyState
          kind={forbidden ? 'forbidden' : 'error'}
          title={message}
          action={
            !forbidden && failure.status !== 401 && (
              <button type="button" className="btn-secondary" onClick={onRetry}>
                Thử lại
              </button>
            )
          }
          details={
            (failure.correlationId || failure.requestId) && <LookupId failure={failure} />
          }
        />
      </div>
    );
  }
  return (
    <div
      role="alert"
      data-testid={forbidden ? 'order-forbidden' : 'order-load-error'}
      className="max-w-4xl border border-[var(--border-strong)] rounded-md p-4 text-sm flex flex-col gap-2"
    >
      <p className="text-[var(--text-primary)]">{message}</p>
      <div className="text-[var(--text-muted)]">
        <LookupId failure={failure} />
      </div>
      {!forbidden && failure.status !== 401 && (
        <button type="button" className="btn-secondary self-start" onClick={onRetry}>
          Thử lại
        </button>
      )}
    </div>
  );
}
