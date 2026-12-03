import React from 'react';
import type { BranchActivityItem } from '@shipde/contracts';
import { ACTION_LABELS, CHANGE_NOTES, fieldChanges, formatOccurredAt } from './format';

const Missing = ({ children }: { children: React.ReactNode }) => (
  <span className="italic text-(--text-muted)">{children}</span>
);

/** One recorded event: action, local time, actor, disclosed change and event correlation. */
export function ActivityEntry({ item }: { item: BranchActivityItem }) {
  const changes = fieldChanges(item);
  const note = CHANGE_NOTES[item.change];
  return (
    <li className="space-y-2 py-4" data-testid={`activity-entry-${item.id}`}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-sm font-semibold text-(--text-primary)">
          {ACTION_LABELS[item.action]}
        </h3>
        <time dateTime={item.occurred_at} className="text-xs tabular-nums text-(--text-secondary)">
          {formatOccurredAt(item.occurred_at)}
        </time>
      </div>
      <dl className="grid grid-cols-1 gap-x-4 gap-y-1 text-sm sm:grid-cols-3">
        <dt className="text-(--text-secondary)">Người thực hiện</dt>
        <dd className="min-w-0 sm:col-span-2">
          {item.actor_id ? (
            <code className="font-mono text-xs break-all">{item.actor_id}</code>
          ) : (
            <Missing>Không có bằng chứng người thực hiện</Missing>
          )}
        </dd>
        {changes.map((change) => (
          <React.Fragment key={change.field}>
            <dt className="text-(--text-secondary)">{change.field}</dt>
            <dd className="sm:col-span-2">
              {change.before !== null && (
                <>
                  <span>{change.before}</span>
                  <span aria-hidden="true"> → </span>
                  <span className="sr-only"> chuyển thành </span>
                </>
              )}
              <span className="font-semibold">{change.after}</span>
            </dd>
          </React.Fragment>
        ))}
        <dt className="text-(--text-secondary)">Mã tra cứu sự kiện</dt>
        <dd className="min-w-0 sm:col-span-2">
          {item.correlation_id ? (
            <code className="font-mono text-xs break-all">{item.correlation_id}</code>
          ) : (
            <Missing>Không có mã tra cứu được ghi nhận</Missing>
          )}
        </dd>
      </dl>
      {note && <p className="text-xs text-(--text-secondary)">{note}</p>}
      {item.protected_changes && item.change !== 'protected' && (
        <p className="text-xs text-(--text-secondary)">
          Sự kiện này cũng thay đổi các trường được bảo vệ, không hiển thị chi tiết.
        </p>
      )}
    </li>
  );
}
