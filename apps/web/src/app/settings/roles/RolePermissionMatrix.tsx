import React from 'react';
import type { PermissionItem, RoleItem } from '@shipde/contracts';

const categoryLabels = new Map([
  ['IAM', 'Tài khoản và phân quyền'],
  ['ORDERS', 'Đơn hàng'],
  ['SHIPMENTS', 'Vận đơn'],
  ['RECONCILIATION', 'Đối soát'],
  ['CLAIMS', 'Khiếu nại'],
  ['AUDIT', 'Nhật ký kiểm toán'],
]);

interface Props {
  roles: RoleItem[];
  permissions: PermissionItem[];
  categories: string[];
}

/**
 * Read-only role × permission grid from GET /permissions and GET /roles.
 * Grouped by feature (permission category); the role header row and group rows stay pinned
 * while scrolling, and the permission column stays pinned when the grid scrolls sideways.
 */
export function RolePermissionMatrix({ roles, permissions, categories }: Props) {
  const order = categories.length
    ? categories
    : Array.from(new Set(permissions.map((p) => p.category)));
  const groups = order
    .map((category) => ({ category, items: permissions.filter((p) => p.category === category) }))
    .filter((g) => g.items.length > 0);
  const grants = new Map(roles.map((r) => [r.id, new Set(r.permissions.map((p) => p.code))]));

  if (!roles.length || !groups.length) return null;

  return (
    <section aria-labelledby="role-matrix-title" className="space-y-3">
      <h2 id="role-matrix-title" className="text-sm font-bold text-slate-900">
        Ma trận quyền
      </h2>
      <div
        className="max-h-128 overflow-auto rounded-xl border border-slate-200 bg-white"
        // Scrollable region must be keyboard-reachable (axe scrollable-region-focusable).
        tabIndex={0}
        role="region"
        aria-labelledby="role-matrix-title"
        data-testid="role-permission-matrix"
      >
        <table className="min-w-full border-separate border-spacing-0 text-xs">
          <thead>
            <tr className="h-11">
              <th
                scope="col"
                className="sticky left-0 top-0 z-30 min-w-56 border-b border-slate-200 bg-slate-50 px-3 text-left font-semibold text-slate-600"
              >
                Quyền
              </th>
              {roles.map((role) => (
                <th
                  key={role.id}
                  scope="col"
                  className="sticky top-0 z-20 min-w-28 border-b border-slate-200 bg-slate-50 px-2 text-center font-semibold text-slate-800"
                >
                  {role.name}
                </th>
              ))}
            </tr>
          </thead>
          {groups.map(({ category, items }) => (
            <tbody key={category}>
              <tr>
                <th
                  scope="colgroup"
                  colSpan={roles.length + 1}
                  className="sticky top-11 z-10 border-b border-slate-200 bg-white px-3 py-2 text-left text-xs font-semibold text-(--text-secondary)"
                >
                  {categoryLabels.get(category) ?? 'Nhóm quyền khác'} · {items.length}
                </th>
              </tr>
              {items.map((perm) => (
                <tr key={perm.code} className="hover:bg-slate-50">
                  <th
                    scope="row"
                    title={perm.description || undefined}
                    className="sticky left-0 z-0 border-b border-slate-100 bg-white px-3 py-2 text-left font-medium text-slate-800"
                  >
                    {perm.name}
                  </th>
                  {roles.map((role) => {
                    const granted = grants.get(role.id)?.has(perm.code) ?? false;
                    return (
                      <td key={role.id} className="border-b border-slate-100 px-2 py-2 text-center">
                        <input
                          type="checkbox"
                          checked={granted}
                          readOnly
                          aria-readonly="true"
                          tabIndex={-1}
                          aria-label={`${role.name}: ${perm.name}`}
                          className="pointer-events-none h-4 w-4 accent-emerald-600"
                        />
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          ))}
        </table>
      </div>
    </section>
  );
}
