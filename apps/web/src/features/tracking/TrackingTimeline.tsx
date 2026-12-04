'use client';

import React from 'react';
import type { ShipmentTracking } from '@shipde/contracts';
import { formatTime, sourceLabel, STATUS_LABEL } from './labels';

/** Carrier events, newest first by occurrence (D2), with the carrier's own text beside ours. */
export function TrackingTimeline({ tracking }: { tracking: ShipmentTracking }) {
  if (tracking.events.length === 0) {
    return (
      <p data-testid="tracking-empty" className="text-sm text-(--text-secondary)">
        Chưa có sự kiện hành trình nào. Sự kiện sẽ xuất hiện khi hãng gửi cập nhật hoặc khi hệ thống
        hỏi trạng thái từ hãng.
      </p>
    );
  }
  return (
    <>
      {tracking.events_truncated && (
        <p role="note" data-testid="tracking-truncated" className="text-sm text-(--text-secondary)">
          Đang hiển thị {tracking.events.length} sự kiện mới nhất trên tổng số{' '}
          <span className="tabular-nums">{tracking.events_total}</span> sự kiện.
        </p>
      )}
      <ol
        aria-label="Sự kiện hành trình, mới nhất trước"
        data-testid="tracking-events"
        className="divide-y divide-(--border-subtle)"
      >
        {tracking.events.map((event) => (
          <li
            key={event.id}
            data-testid={`tracking-event-${event.id}`}
            className="flex flex-col gap-1 py-3 sm:flex-row sm:gap-4"
          >
            <time dateTime={event.occurred_at} className="text-sm tabular-nums sm:w-44 sm:shrink-0">
              {formatTime(event.occurred_at)}
            </time>
            <div className="space-y-0.5">
              <p className="font-semibold text-(--text-primary)">
                {STATUS_LABEL[event.normalized_status]}
              </p>
              <p className="text-sm text-(--text-secondary) break-words">
                Trạng thái của hãng: <span className="font-mono">{event.raw_status}</span>
              </p>
              <p className="text-xs text-(--text-muted)">
                Nhận lúc <span className="tabular-nums">{formatTime(event.received_at)}</span> ·{' '}
                {sourceLabel(event.source)}
              </p>
            </div>
          </li>
        ))}
      </ol>
    </>
  );
}
