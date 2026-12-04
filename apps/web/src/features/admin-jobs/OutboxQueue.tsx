'use client';

import React from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';
import {
  CorrelationId,
  ErrorPanel,
  ForbiddenPanel,
  LoadingPanel,
} from '@/components/notifications/StatePanels';
import { OUTBOX_PAGE_SIZE, OUTBOX_STATUSES, type OutboxStatus } from './outbox-api';
import { OutboxRow } from './OutboxRow';
import { useOutboxEvents } from './useOutboxEvents';

export const STATUS_LABEL: Record<OutboxStatus, string> = {
  FAILED: 'Hết lượt thử (dead letter)',
  PENDING: 'Đang chờ',
  PROCESSING: 'Đang xử lý',
};
const EMPTY_TEXT: Record<OutboxStatus, string> = {
  FAILED: 'Không có sự kiện nào đã hết lượt thử.',
  PENDING: 'Không có sự kiện nào đang chờ gửi.',
  PROCESSING: 'Không có sự kiện nào đang được xử lý.',
};

/** FEAT-ADM-02 Slice B: Quản trị Ship Dễ → Job/queue, outbox inspection (read only). */
export function OutboxQueue({
  token,
  onSessionInvalid,
}: {
  token: string;
  onSessionInvalid: () => void;
}) {
  const q = useOutboxEvents(token, onSessionInvalid);

  if (q.denied?.kind === 'forbidden') {
    return (
      <ForbiddenPanel
        message={q.denied.message}
        correlationId={q.denied.correlationId}
        links={[{ href: '/', label: 'Về bảng điều khiển' }]}
        onRetry={q.recheck}
      />
    );
  }
  // The page swaps to its sign-in panel once the session is dropped.
  if (q.denied) return null;

  const items = q.data?.items ?? [];
  const lastPage = q.data ? Math.max(1, Math.ceil(q.data.total / OUTBOX_PAGE_SIZE)) : q.page;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div role="group" aria-label="Trạng thái sự kiện" className="flex flex-wrap gap-2">
          {OUTBOX_STATUSES.map((status) => (
            <button
              key={status}
              type="button"
              data-testid={`status-${status}`}
              aria-pressed={q.status === status}
              className={q.status === status ? 'btn-primary' : 'btn-secondary'}
              onClick={() => q.showStatus(status)}
            >
              {STATUS_LABEL[status]}
              <span className="ml-2 tabular-nums" data-testid={`count-${status}`}>
                {q.counts ? q.counts[status].toLocaleString('vi-VN') : '–'}
              </span>
            </button>
          ))}
        </div>
        <button
          type="button"
          className="btn-secondary inline-flex items-center gap-2"
          disabled={q.loading}
          onClick={q.reload}
        >
          <RefreshCw aria-hidden="true" className="h-4 w-4" />
          {q.loading ? 'Đang tải…' : 'Tải lại'}
        </button>
      </div>

      {q.loading ? (
        <LoadingPanel label="Đang tải hàng đợi" />
      ) : q.error?.kind === 'validation' ? (
        <section role="alert" data-testid="state-validation" className="modern-card space-y-3 p-6">
          <h2 className="flex items-center gap-2 font-semibold">
            <AlertTriangle aria-hidden="true" className="h-5 w-5 text-(--status-warn-text)" />
            Không áp dụng được bộ lọc
          </h2>
          <p className="text-sm text-(--text-secondary)">{q.error.message}</p>
          <CorrelationId value={q.error.correlationId} />
          <button type="button" className="btn-secondary" onClick={q.reset}>
            Về danh sách mặc định
          </button>
        </section>
      ) : q.error ? (
        <ErrorPanel title="Không tải được hàng đợi" error={q.error} onRetry={q.reload} />
      ) : items.length === 0 ? (
        <section data-testid="state-empty" className="modern-card space-y-3 p-6 text-center">
          <h2 className="font-semibold">
            {q.page > 1 ? 'Trang này không còn sự kiện nào' : EMPTY_TEXT[q.status]}
          </h2>
          {q.page > 1 && (
            <button type="button" className="btn-secondary" onClick={() => q.setPage(1)}>
              Về trang đầu
            </button>
          )}
        </section>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-(--border-subtle) bg-(--bg-card)">
          <table className="modern-table" data-testid="outbox-table">
            <caption className="sr-only">
              {STATUS_LABEL[q.status]}, cũ nhất trước, trang {q.page}
            </caption>
            <thead>
              <tr>
                <th scope="col">Loại sự kiện</th>
                <th scope="col">Lần thử</th>
                <th scope="col">Lỗi gửi</th>
                <th scope="col">Lên lịch lúc</th>
                <th scope="col">Tạo lúc</th>
                <th scope="col">Mã tương quan</th>
              </tr>
            </thead>
            <tbody>
              {items.map((event) => (
                <OutboxRow key={event.id} event={event} />
              ))}
            </tbody>
          </table>
        </div>
      )}

      {q.data && <CorrelationId value={q.data.correlationId} />}
      <nav aria-label="Phân trang" className="flex items-center justify-end gap-3 text-sm">
        <button
          type="button"
          className="btn-secondary"
          disabled={q.loading || q.page <= 1}
          onClick={() => q.setPage(q.page - 1)}
        >
          Trang trước
        </button>
        <span className="tabular-nums" aria-live="polite">
          Trang {q.page}
          {q.data ? ` / ${lastPage}` : ''}
        </span>
        <button
          type="button"
          className="btn-secondary"
          disabled={q.loading || !q.data || q.page >= lastPage}
          onClick={() => q.setPage(q.page + 1)}
        >
          Trang sau
        </button>
      </nav>
    </div>
  );
}
