import React from 'react';
import { formatOccurredAt } from '@/features/branch-activity/format';
import { AuditChanges, hasChanges } from './AuditChanges';
import type { AuditEntry } from './api';
import { auditActionLabel } from './labels';

export const COLUMNS = [
  'Thời gian',
  'Hành động',
  'Loại đối tượng',
  'Mã đối tượng',
  'Người thực hiện',
];

const Missing = ({ children }: { children: React.ReactNode }) => (
  <span className="italic text-(--text-muted)">{children}</span>
);

/** Never throws while rendering; the decoder already refuses a time the formatter cannot show. */
function showTime(iso: string): string {
  try {
    return formatOccurredAt(iso);
  } catch {
    return iso;
  }
}

export function AuditRow({ item, testId }: { item: AuditEntry; testId: string }) {
  const actionLabel = auditActionLabel(item.action);
  const changes = hasChanges(item);
  return (
    <>
      <tr data-testid={testId} className="border-t border-(--border-subtle)">
        <td className="whitespace-nowrap px-3 py-2 tabular-nums">
          <time dateTime={item.occurred_at}>{showTime(item.occurred_at)}</time>
        </td>
        <td className="px-3 py-2">
          {actionLabel ?? (
            <code className="break-all text-xs text-(--text-muted)">{item.action}</code>
          )}
        </td>
        <td className="px-3 py-2 font-mono text-xs break-all">{item.entity_type}</td>
        <td className="px-3 py-2 font-mono text-xs break-all">
          {item.entity_id ?? <Missing>Không hiển thị (mã không chuẩn)</Missing>}
        </td>
        <td className="px-3 py-2">
          {item.actor_user_id ? (
            `Người dùng ${item.actor_user_id.slice(0, 8)}…`
          ) : (
            <Missing>Hệ thống hoặc không xác định</Missing>
          )}
        </td>
      </tr>
      {changes && (
        <tr>
          <td colSpan={COLUMNS.length} className="px-3 pb-2">
            <AuditChanges item={item} />
          </td>
        </tr>
      )}
    </>
  );
}
