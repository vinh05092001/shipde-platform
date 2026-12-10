'use client';

import React from 'react';
import type { NotificationDeliveryRecoveryItemDto } from '@shipde/contracts';
import { formatNoticeTime, SeverityBadge } from './NotificationRow';
import { STATE_LABELS } from './RecoveryOutcome';

export function DeliveryRow({
  item,
  timezone,
  hasCommand,
  onOpen,
}: {
  item: NotificationDeliveryRecoveryItemDto;
  timezone: string | null;
  hasCommand: boolean;
  onOpen: () => void;
}) {
  const titleId = `delivery-${item.id}`;
  const details: [string, string][] = [
    ['Người nhận', item.recipient_email_masked ?? 'Không có email'],
    ['Lần thử', String(item.attempts)],
    ['Mã lần gửi', item.provider_submission_id ?? 'Không có'],
    ['Mã email từ nhà cung cấp', item.provider_message_id ?? 'Chưa có'],
    ['Mã lỗi', item.last_error_code ?? 'Không có'],
    ['Cập nhật', formatNoticeTime(item.updated_at, timezone)],
  ];
  return (
    <li data-testid="delivery" data-delivery-id={item.id} className="modern-card space-y-3 p-4">
      <div className="flex flex-wrap items-center gap-2">
        <SeverityBadge severity={item.severity} />
        <span className="badge-warn">
          {Object.hasOwn(STATE_LABELS, item.state)
            ? STATE_LABELS[item.state]
            : 'Chưa rõ trạng thái'}
        </span>
      </div>
      <h2 id={titleId} className="font-semibold break-words">
        {item.title}
      </h2>
      <dl className="grid gap-2 text-sm sm:grid-cols-2">
        {details.map(([label, value]) => (
          <div key={label}>
            <dt className="text-(--text-secondary)">{label}</dt>
            <dd
              className={
                label.startsWith('Mã ') ? 'break-all text-meta text-(--text-muted)' : 'break-all'
              }
            >
              {value}
            </dd>
          </div>
        ))}
      </dl>
      {item.provider_submission_id ? (
        <button type="button" className="btn-secondary" aria-describedby={titleId} onClick={onOpen}>
          {hasCommand ? 'Xem lệnh đang chờ kết quả' : 'Xử lý'}
        </button>
      ) : (
        <p className="text-sm text-(--text-secondary)">
          Email này không có mã lần gửi, nên không thể xử lý tại đây.
        </p>
      )}
    </li>
  );
}
