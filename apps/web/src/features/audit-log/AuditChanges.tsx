import React from 'react';
import { STATUS_FILTER_OPTIONS, USER_ROLE_LABELS } from '@/features/user-list/user-list-query';
import { EyeOff } from 'lucide-react';
import type { AuditChangeSnapshot, AuditChangeValue, AuditEntry } from './api';

/** A2 change view: the masked before/after values exactly as the API gives them. */
export function hasChanges(item: AuditEntry): boolean {
  return Boolean(item.before || item.after || item.protected_changes);
}

const fieldLabels = new Map<string, string>([
  ['status', 'Trạng thái'],
  ['role', 'Vai trò'],
  ['is_default', 'Chi nhánh mặc định'],
  ['store_scopes', 'Phạm vi cửa hàng'],
  ['warehouse_scopes', 'Phạm vi kho'],
  ['carrier_account_scopes', 'Phạm vi tài khoản vận chuyển'],
  ['custom_role_id', 'Vai trò tùy chỉnh'],
  ['permissions', 'Quyền hạn'],
  ['permission_profile', 'Quyền kết nối'],
]);

const Muted = ({ children }: { children: React.ReactNode }) => (
  <span className="italic text-(--text-muted)">{children}</span>
);

const valueLabels = new Map<string, string>([
  ...STATUS_FILTER_OPTIONS.filter((option) => option.value !== 'ALL').map(
    ({ value, label }) => [value, label] as const
  ),
  ...Object.entries(USER_ROLE_LABELS),
  ['PLATFORM_ADMIN', 'Quản trị viên nền tảng'],
  ['INACTIVE', 'Tạm ngưng'],
  ['OBSERVE', 'Chỉ theo dõi'],
  ['ACTION', 'Được thao tác'],
  ['TRUE', 'Có'],
  ['FALSE', 'Không'],
  ['*', 'Tất cả'],
]);

function Value({ value }: { value: AuditChangeValue | undefined }) {
  if (value === undefined) return <Muted>—</Muted>;
  if (value === null) return <Muted>(trống)</Muted>;
  if (Array.isArray(value) && !value.length) return <Muted>(danh sách trống)</Muted>;
  const raw = Array.isArray(value) ? value.join(', ') : String(value);
  const label = valueLabels.get(raw.toUpperCase());
  return (
    <span className="inline-flex flex-col align-middle">
      {label && <span>{label}</span>}
      <code className="text-xs text-(--text-muted)">{raw}</code>
    </span>
  );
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
    <div data-testid={`audit-changes-${item.id}`} className="space-y-2 text-sm">
      {fields.length > 0 && (
        <dl className="space-y-1">
          {fields.map((field) => (
            <div key={field} className="flex flex-wrap gap-x-3">
              <dt className="break-all font-medium text-(--text-secondary)">
                {fieldLabels.get(field) ?? <code className="text-(--text-muted)">{field}</code>}
              </dt>
              <dd className="break-all text-(--text-secondary)">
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
