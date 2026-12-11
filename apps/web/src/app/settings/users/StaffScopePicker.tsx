'use client';

import { sessionFetch as fetch } from '@/lib/session-transport';
import { useEffect, useRef, useState } from 'react';
import {
  branchListPath,
  readBranchPage,
  type BranchListQuery,
} from '@/features/branch-list/branch-list-query';
import {
  readWarehousePage,
  warehouseListPath,
  type WarehouseListQuery,
} from '@/features/warehouse-list/list-query';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
const LIMIT = 100;
type ScopeKind = 'branch' | 'warehouse';
type ScopeOption = { id: string; code: string; name?: string };
type ScopeView =
  | { kind: 'loading' | 'error' | 'directory-denied' }
  | { kind: 'ready'; options: ScopeOption[] };

async function loadOptions(
  kind: ScopeKind,
  token: string,
  signal: AbortSignal
): Promise<ScopeView> {
  const options = new Map<string, ScopeOption>();
  let lastPage = 1;
  for (let page = 1; page <= lastPage; page += 1) {
    const branch: BranchListQuery = { page, limit: LIMIT, sort: '', status: 'ACTIVE' };
    const warehouse: WarehouseListQuery = { page, limit: LIMIT, sort: '', status: 'active' };
    const path = kind === 'branch' ? branchListPath(branch) : warehouseListPath(warehouse);
    const response = await fetch(API_BASE + path, {
      headers: { Accept: 'application/json', Authorization: 'Bearer ' + token },
      signal,
    });
    if (kind === 'branch' && response.status === 403) return { kind: 'directory-denied' };
    if (!response.ok) throw new Error('Scope list unavailable');
    const body: unknown = await response.json();
    const result =
      kind === 'branch' ? readBranchPage(body, branch) : readWarehousePage(body, warehouse);
    if (!result) throw new Error('Scope list invalid');
    if (page === 1) lastPage = Math.ceil(result.total / LIMIT);
    for (const { id, code, name } of result.rows) options.set(id, { id, code, name });
  }
  return { kind: 'ready', options: Array.from(options.values()) };
}

type StaffScopePickerProps = {
  kind: ScopeKind;
  token: string | null;
  selected: string[];
  actorScopes: readonly string[];
  onChange: (scopes: string[]) => void;
};

export function StaffScopePicker({
  kind,
  token,
  selected,
  actorScopes,
  onChange,
}: StaffScopePickerProps) {
  const [view, setView] = useState<ScopeView>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const beforeWildcard = useRef<string[]>([]);
  const hasWildcard = selected.includes('*');
  const canGrantAll = actorScopes.includes('*');
  const field = kind === 'branch' ? 'chi nhánh' : 'kho';
  // Managing staff scopes and reading the branch directory are independent permissions.
  const options =
    view.kind === 'ready'
      ? view.options
      : view.kind === 'directory-denied'
        ? Array.from(new Set(actorScopes))
            .filter((scope) => scope !== '*')
            .map((scope) => ({ id: scope, code: scope, name: undefined }))
        : [];
  const hasOptions = view.kind === 'ready' || view.kind === 'directory-denied';
  const selectable = options.flatMap((option) => {
    const grant = canGrantAll
      ? option.id
      : [option.id, option.code].find((scope) => actorScopes.includes(scope));
    return grant ? [{ ...option, grant }] : [];
  });
  const unlisted = selected.filter(
    (scope) =>
      scope !== '*' && !selectable.some((option) => option.id === scope || option.code === scope)
  );

  useEffect(() => {
    if (!token) return;
    const controller = new AbortController();
    void loadOptions(kind, token, controller.signal).then(
      (result) => {
        if (!controller.signal.aborted) setView(result);
      },
      () => {
        if (!controller.signal.aborted) setView({ kind: 'error' });
      }
    );
    return () => controller.abort();
  }, [attempt, kind, token]);

  return (
    <fieldset className="space-y-2 rounded-xl border border-(--border-subtle) bg-(--bg-subtle) p-3">
      <legend className="px-1 font-semibold">Phạm vi {field}</legend>
      <label className="flex items-center gap-2 font-medium">
        <input
          type="checkbox"
          data-testid={kind === 'branch' ? 'store-scope-wildcard' : 'warehouse-scope-wildcard'}
          checked={hasWildcard}
          disabled={!token || !canGrantAll || !hasOptions}
          onChange={(event) => {
            if (event.target.checked) {
              beforeWildcard.current = selected;
              onChange(['*']);
            } else {
              onChange(beforeWildcard.current);
            }
          }}
        />
        Tất cả {field}
      </label>

      {token && view.kind === 'loading' && <p role="status">Đang tải {field}…</p>}
      {!token && <p>Chưa có phiên để tải {field}.</p>}
      {token && view.kind === 'directory-denied' && (
        <p role="status">Chỉ hiện phạm vi bạn có thể cấp từ quyền hiện tại.</p>
      )}
      {token && view.kind === 'error' && (
        <div className="flex flex-wrap items-center gap-2">
          <p role="status">Không tải được danh sách {field}.</p>
          <button
            type="button"
            className="btn-secondary"
            onClick={() => {
              setView({ kind: 'loading' });
              setAttempt((value) => value + 1);
            }}
          >
            Tải lại {field}
          </button>
        </div>
      )}

      {!hasWildcard && (
        <div className="max-h-40 space-y-2 overflow-y-auto">
          {selectable.length === 0 && (view.kind === 'ready' || (hasOptions && !canGrantAll)) && (
            <p>Không có {field} để cấp quyền.</p>
          )}
          {selectable.map(({ id, code, name, grant }) => (
            <label key={id} className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={selected.includes(id) || selected.includes(code)}
                onChange={(event) =>
                  onChange(
                    event.target.checked
                      ? [...selected, grant]
                      : selected.filter((scope) => scope !== id && scope !== code)
                  )
                }
              />
              {name ? `${name} (${code})` : code}
            </label>
          ))}
          {unlisted.length > 0 && (
            <p className="wrap-anywhere text-(--text-secondary)">
              Phạm vi đã gán ngoài danh sách: {unlisted.join(', ')}
            </p>
          )}
        </div>
      )}
    </fieldset>
  );
}
