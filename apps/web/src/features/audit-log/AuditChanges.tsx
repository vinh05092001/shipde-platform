import React from 'react';
import { EyeOff } from 'lucide-react';
import type { AuditChangeSnapshot, AuditChangeValue, AuditEntry } from './api';

/** A2 change view: the masked before/after values exactly as the API gives them. */
export function hasChanges(item: AuditEntry): boolean {
  return Boolean(item.before || item.after || item.protected_changes);
}

const Muted = ({ children }: { children: React.ReactNode }) => (
  <span className="italic text-(--text-muted)">{children}</span>
);

function Value({ value }: { value: AuditChangeValue | undefined }) {
  if (value === undefined) return <Muted>—</Muted>;
  if (value === null) return <Muted>(trống)</Muted>;
  if (Array.isArray(value))
    return value.length ? <>{value.join(', ')}</> : <Muted>(danh sách trống)</Muted>;
  return <>{String(value)}</>;
}

/** Own fields only: a name like `constructor` on one side must not read the prototype. */
const pick = (snapshot: AuditChangeSnapshot | null, field: string) =>
  snapshot && Object.hasOwn(snapshot, field) ? snapshot[field] : undefined;

const fieldsOf = (before: AuditChangeSnapshot | null, after: AuditChangeSnapshot | null) => [
  ...new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})]),
];

/** Field-by-field before → after for one event; a note when the API withheld some fields. */
export function AuditChanges({ item }: { item: AuditEntry }) {
  const before = item.before ?? null;
  const after = item.after ?? null;
  const fields = fieldsOf(before, after);
  return (
    <div data-testid={`audit-changes-${item.id}`} className="space-y-1 text-xs">
      {fields.length > 0 && (
        <dl className="space-y-1">
          {fields.map((field) => (
            <div key={field} className="flex flex-wrap gap-x-3">
              <dt className="font-mono break-all text-(--text-secondary)">{field}</dt>
              <dd className="font-mono break-all">
                <Value value={pick(before, field)} /> <span aria-hidden="true">→</span>
                <span className="sr-only">thành</span> <Value value={pick(after, field)} />
              </dd>
            </div>
          ))}
        </dl>
      )}
      {item.protected_changes && (
        <p
          data-testid={`audit-protected-${item.id}`}
          className="flex items-center gap-1 text-(--text-secondary)"
        >
          <EyeOff aria-hidden="true" className="h-3 w-3" />
          Một số thay đổi được ẩn
        </p>
      )}
    </div>
  );
}
