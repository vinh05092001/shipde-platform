import React, { useState } from 'react';
import type { OutboxEventSummary } from '@shipde/contracts';
import type { OutboxCommandAction } from './outbox-command-api';

const BUSINESS_TIME = new Intl.DateTimeFormat('vi-VN', {
  timeZone: 'Asia/Ho_Chi_Minh',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

/** A validated RFC 3339 time shown in business time (Asia/Ho_Chi_Minh). */
export function formatQueueTime(value: string): string {
  const iso = value.toUpperCase().replace(/(\.\d{1,3})\d*/, '$1');
  return BUSINESS_TIME.format(new Date(iso));
}

/** One queued event: closed A1 fields only; payload and error text never reach the browser. */
export function OutboxRow({
  event,
  busy = false,
  onCommand,
}: {
  event: OutboxEventSummary;
  busy?: boolean;
  onCommand?: (event: OutboxEventSummary, action: OutboxCommandAction) => void;
}) {
  const [confirmDiscard, setConfirmDiscard] = useState(false);

  return (
    <tr data-testid={`outbox-row-${event.id}`}>
      <td className="font-mono text-sm break-all">
        {event.event_type ?? <span className="text-(--text-muted)">Không hiển thị được</span>}
      </td>
      <td className="tabular-nums">{event.attempts}</td>
      <td>
        {event.has_error ? (
          <span className="badge-warn">Có lỗi (ẩn nội dung)</span>
        ) : (
          <span className="text-(--text-secondary)">Không ghi nhận</span>
        )}
      </td>
      <td className="tabular-nums">
        <time dateTime={event.scheduled_at}>{formatQueueTime(event.scheduled_at)}</time>
      </td>
      <td className="tabular-nums">
        <time dateTime={event.created_at}>{formatQueueTime(event.created_at)}</time>
      </td>
      <td className="font-mono text-xs break-all">
        {event.correlation_id ?? <span className="text-(--text-muted)">Không có mã hợp lệ</span>}
      </td>
      {onCommand && event.status === 'FAILED' && (
        <td>
          <div className="flex flex-wrap gap-1.5">
            <button
              type="button"
              className="btn-secondary text-xs"
              disabled={busy}
              data-testid={`outbox-requeue-${event.id}`}
              onClick={() => {
                setConfirmDiscard(false);
                onCommand(event, 'requeue');
              }}
            >
              Đưa lại hàng đợi
            </button>
            {confirmDiscard ? (
              <>
                <button
                  type="button"
                  className="btn-primary text-xs"
                  disabled={busy}
                  data-testid={`outbox-discard-confirm-${event.id}`}
                  onClick={() => {
                    setConfirmDiscard(false);
                    onCommand(event, 'discard');
                  }}
                >
                  Xác nhận bỏ
                </button>
                <button
                  type="button"
                  className="btn-secondary text-xs"
                  disabled={busy}
                  data-testid={`outbox-discard-cancel-${event.id}`}
                  onClick={() => setConfirmDiscard(false)}
                >
                  Hủy
                </button>
              </>
            ) : (
              <button
                type="button"
                className="btn-secondary text-xs"
                disabled={busy}
                data-testid={`outbox-discard-${event.id}`}
                onClick={() => setConfirmDiscard(true)}
              >
                Bỏ sự kiện
              </button>
            )}
          </div>
        </td>
      )}
    </tr>
  );
}
