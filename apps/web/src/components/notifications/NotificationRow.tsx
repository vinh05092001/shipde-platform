'use client';

import React from 'react';
import Link from 'next/link';
import { AlertOctagon, AlertTriangle, CheckCircle2, Info } from 'lucide-react';
import type { NotificationItemDto } from '@shipde/contracts';
import { internalPath } from './internal-link';

const SOURCE_LABELS: Record<string, string> = {
  user: 'người dùng',
  invitation: 'lời mời',
  shipment: 'vận đơn',
  order: 'đơn hàng',
  branch: 'chi nhánh',
  warehouse: 'kho hàng',
  claim: 'hồ sơ khiếu nại',
  reconciliation: 'bản đối soát',
};

export const SEVERITY: Record<
  NotificationItemDto['severity'],
  { label: string; badge: string; Icon: typeof Info }
> = {
  critical: { label: 'Nghiêm trọng', badge: 'badge-risk', Icon: AlertOctagon },
  high: { label: 'Cao', badge: 'badge-warn', Icon: AlertTriangle },
  medium: { label: 'Trung bình', badge: 'badge-info', Icon: Info },
};

export function SeverityBadge({ severity }: { severity: NotificationItemDto['severity'] }) {
  const { label, badge, Icon } = SEVERITY[severity];
  return (
    <span className={badge}>
      <Icon aria-hidden="true" className="h-3.5 w-3.5" />
      <span>
        <span className="sr-only">Mức độ: </span>
        {label}
      </span>
    </span>
  );
}

/** Without the recipient's timezone, the time is shown in UTC and says so. */
export function formatNoticeTime(iso: string, timezone: string | null): string {
  const options = { dateStyle: 'short', timeStyle: 'short' } as const;
  if (timezone) {
    try {
      return new Intl.DateTimeFormat('vi-VN', { ...options, timeZone: timezone }).format(
        new Date(iso)
      );
    } catch {
      // Unknown timezone name: use UTC below.
    }
  }
  return `${new Intl.DateTimeFormat('vi-VN', { ...options, timeZone: 'UTC' }).format(new Date(iso))} (UTC)`;
}

export function NotificationRow({
  item,
  timezone,
  busy,
  onMarkRead,
}: {
  item: NotificationItemDto;
  timezone: string | null;
  busy: boolean;
  onMarkRead: (id: string) => void;
}) {
  const path = internalPath(item.link_path);
  const source = item.source_type.toLowerCase();
  const sourceLabel = Object.hasOwn(SOURCE_LABELS, source) ? SOURCE_LABELS[source] : 'hồ sơ nguồn';
  const unread = item.read_at === null;
  const titleId = `notice-${item.id}`;
  return (
    <li
      data-testid="notice"
      data-notice-id={item.id}
      className={`modern-card p-4 ${unread ? 'border-l-4 border-l-(--primary)' : ''}`}
    >
      <article aria-labelledby={titleId} className="space-y-2">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <SeverityBadge severity={item.severity} />
          <span className="font-semibold">{unread ? 'Chưa đọc' : 'Đã đọc'}</span>
          {item.status === 'RESOLVED' && (
            <span className="badge-ok">
              <CheckCircle2 aria-hidden="true" className="h-3.5 w-3.5" />
              Đã xử lý
            </span>
          )}
          {item.digest_count > 1 && (
            <span className="badge-info">Gộp {item.digest_count} sự kiện</span>
          )}
          <time dateTime={item.created_at} className="text-(--text-secondary) sm:ml-auto">
            {formatNoticeTime(item.created_at, timezone)}
          </time>
        </div>
        <h2 id={titleId} className="font-semibold break-words">
          {item.title}
        </h2>
        <p className="text-sm break-words">{item.body}</p>
        <p className="text-xs break-words text-(--text-secondary)">Loại: {item.event_label}</p>
        <div className="flex flex-wrap items-center gap-2">
          {/* Opening the link is plain navigation. It never changes read state. */}
          {path ? (
            <Link
              href={path}
              prefetch={false}
              className="btn-secondary max-w-full"
              aria-describedby={titleId}
            >
              <span className="break-all">Mở {sourceLabel}</span>
            </Link>
          ) : (
            <span className="text-sm break-all text-(--text-secondary)">
              Nguồn: {sourceLabel} (không có liên kết hợp lệ)
            </span>
          )}
          {unread && (
            <button
              type="button"
              className="btn-secondary"
              aria-describedby={titleId}
              aria-disabled={busy}
              onClick={() => onMarkRead(item.id)}
            >
              Đánh dấu đã đọc
            </button>
          )}
        </div>
      </article>
    </li>
  );
}
