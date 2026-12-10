import React, { useId, useState } from 'react';
import { ChevronDown, History } from 'lucide-react';
import { AuditChanges, hasChanges } from './AuditChanges';
import type { AuditEntry } from './api';
import { auditActionLabel, auditEntityLabels } from './labels';

const columns = ['Thời gian', 'Hành động', 'Đối tượng', 'Người thực hiện', 'Thay đổi'];
const dayFormat = new Intl.DateTimeFormat('vi-VN', {
  timeZone: 'Asia/Ho_Chi_Minh',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
});
const clockFormat = new Intl.DateTimeFormat('vi-VN', {
  timeZone: 'Asia/Ho_Chi_Minh',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

function showTime(format: Intl.DateTimeFormat, iso: string) {
  try {
    return format.format(new Date(iso));
  } catch {
    return iso;
  }
}

function Label({ label, code, fallback }: { label?: string; code: string; fallback: string }) {
  return (
    <>
      {label ?? (
        <>
          {fallback}
          <code className="block break-all font-mono text-xs text-(--text-muted)">{code}</code>
        </>
      )}
    </>
  );
}

function AuditRow({ item, testId }: { item: AuditEntry; testId: string }) {
  const [open, setOpen] = useState(false);
  const detailId = useId();
  return (
    <>
      <tr
        data-testid={testId}
        className="grid min-w-0 gap-2 border-b border-(--border-subtle) p-3 md:table-row"
      >
        <td className="tabular-nums text-(--text-secondary) md:px-3 md:py-3">
          <time dateTime={item.occurred_at}>{showTime(clockFormat, item.occurred_at)}</time>
        </td>
        <td className="min-w-0 font-medium md:px-3 md:py-3">
          <span className="flex items-start gap-2">
            <History aria-hidden="true" size={16} className="mt-0.5 shrink-0 text-(--primary)" />
            <span className="min-w-0">
              <Label
                label={auditActionLabel(item.action)}
                code={item.action}
                fallback="Sự kiện khác"
              />
            </span>
          </span>
        </td>
        <td className="min-w-0 md:px-3 md:py-3">
          <span className="text-(--text-secondary) md:hidden">Đối tượng · </span>
          <Label
            label={auditEntityLabels.get(item.entity_type)}
            code={item.entity_type}
            fallback="Đối tượng khác"
          />
          <span className="block text-xs text-(--text-muted)">
            {item.entity_id ? <code>{item.entity_id.slice(0, 8)}…</code> : 'Chưa có mã đối tượng'}
          </span>
        </td>
        <td className="md:px-3 md:py-3">
          <span className="text-(--text-secondary) md:hidden">Người thực hiện · </span>
          {item.actor_user_id ? (
            <>
              Người dùng{' '}
              <code className="text-xs text-(--text-secondary)">
                {item.actor_user_id.slice(0, 8)}…
              </code>
            </>
          ) : (
            'Hệ thống hoặc không xác định'
          )}
        </td>
        <td className="md:px-3 md:py-3">
          {hasChanges(item) ? (
            <button
              type="button"
              className="btn-secondary whitespace-nowrap"
              aria-expanded={open}
              aria-controls={open ? detailId : undefined}
              onClick={() => setOpen(!open)}
            >
              <ChevronDown size={14} aria-hidden="true" className={open ? 'rotate-180' : ''} />
              {open ? 'Thu gọn' : 'Xem thay đổi'}
            </button>
          ) : (
            <span className="hidden text-(--text-muted) md:inline">—</span>
          )}
        </td>
      </tr>
      {open && (
        <tr id={detailId} className="block bg-(--bg-subtle) md:table-row">
          <td colSpan={columns.length} className="block p-3 md:table-cell">
            <AuditChanges item={item} />
          </td>
        </tr>
      )}
    </>
  );
}

export function AuditTable({ items, prefix }: { items: AuditEntry[]; prefix: string }) {
  const days = new Map<string, AuditEntry[]>();
  for (const item of items) {
    const day = showTime(dayFormat, item.occurred_at);
    const entries = days.get(day);
    if (entries) entries.push(item);
    else days.set(day, [item]);
  }
  return (
    <table data-testid={prefix + '-table'} className="block w-full text-left text-sm md:table">
      <caption className="sr-only">Sự kiện theo ngày, mới nhất trước</caption>
      <thead className="sr-only bg-(--bg-subtle) text-xs text-(--text-secondary) md:not-sr-only md:table-header-group">
        <tr>
          {columns.map((column) => (
            <th scope="col" key={column} className="px-3 py-2 font-medium">
              {column}
            </th>
          ))}
        </tr>
      </thead>
      {Array.from(days, ([day, events]) => (
        <tbody key={day} className="block md:table-row-group">
          <tr className="block md:table-row">
            <th
              scope="rowgroup"
              colSpan={columns.length}
              className="block border-y border-(--border-subtle) bg-(--bg-subtle) px-3 py-2 text-xs font-semibold tabular-nums md:table-cell"
            >
              {day}
            </th>
          </tr>
          {events.map((item) => (
            <AuditRow key={item.id} item={item} testId={prefix + '-row-' + item.id} />
          ))}
        </tbody>
      ))}
    </table>
  );
}
