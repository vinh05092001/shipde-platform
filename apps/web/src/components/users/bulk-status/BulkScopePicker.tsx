'use client';

import { sessionFetch as fetch } from '@/lib/session-transport';
import { useEffect, useRef, useState } from 'react';
import {
  branchListPath,
  DEFAULT_QUERY as branchQuery,
  readBranchPage,
} from '@/features/branch-list/branch-list-query';
import {
  DEFAULT_QUERY as warehouseQuery,
  readWarehousePage,
  warehouseListPath,
} from '@/features/warehouse-list/list-query';
import { MAX_SCOPES_PER_FIELD, type ScopeField } from './bulk-status-command';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
const LABELS = {
  store_scopes: { name: 'chi nhánh', all: 'Tất cả chi nhánh' },
  warehouse_scopes: { name: 'kho hàng', all: 'Tất cả kho hàng' },
};
const PAGE_SIZE = 20;
const PAGE_CAP = 10_000;

type Location = { id: string; code: string; name: string };
type Page = { rows: Location[]; total: number };
type View = { kind: 'ready'; data: Page } | { kind: 'denied' | 'failed' };

async function readLocations(field: ScopeField, page: number, token: string, signal: AbortSignal) {
  const query = { page, limit: PAGE_SIZE };
  const branch = { ...branchQuery, ...query };
  const warehouse = { ...warehouseQuery, ...query };
  const isBranch = field === 'store_scopes';
  const path = isBranch ? branchListPath(branch) : warehouseListPath(warehouse);
  const response = await fetch(API_BASE + path, {
    headers: { Authorization: `Bearer ${token}` },
    cache: 'no-store',
    signal,
  });
  if (response.status !== 200) return { status: response.status, data: null };
  const json: unknown = await response.json();
  return {
    status: response.status,
    data: isBranch ? readBranchPage(json, branch) : readWarehousePage(json, warehouse),
  };
}

export function BulkScopePicker({
  field,
  token,
  grants,
  value,
  disabled,
  onChange,
  onSignedOut,
}: {
  field: ScopeField;
  token: string;
  grants: readonly string[];
  value: readonly string[];
  disabled: boolean;
  onChange: (value: readonly string[]) => void;
  onSignedOut: () => void;
}) {
  const labels = LABELS[field];
  const [page, setPage] = useState(() => (value.length > 0 && !value.includes('*') ? 1 : 0));
  const [attempt, setAttempt] = useState(0);
  const [view, setView] = useState<View | null>(null);
  const signOut = useRef(onSignedOut);
  useEffect(() => {
    signOut.current = onSignedOut;
  }, [onSignedOut]);
  useEffect(() => {
    if (!page) return;
    const controller = new AbortController();
    void readLocations(field, page, token, controller.signal)
      .then(({ data, status }) => {
        if (controller.signal.aborted) return;
        if (status === 401) return signOut.current();
        setView(data ? { kind: 'ready', data } : { kind: status === 403 ? 'denied' : 'failed' });
      })
      .catch(() => {
        if (!controller.signal.aborted) setView({ kind: 'failed' });
      });
    return () => controller.abort();
  }, [field, token, page, attempt]);

  const all = grants.includes('*');
  const allSelected = value.includes('*');
  const loadPage = (next: number) => {
    setView(null);
    if (page === next) setAttempt((current) => current + 1);
    else setPage(next);
  };
  const data = view?.kind === 'ready' ? view.data : null;
  const choices = data
    ? data.rows.flatMap((location) => {
        const scope = all || grants.includes(location.id) ? location.id : location.code;
        return all || grants.includes(scope)
          ? [{ id: location.id, name: location.name, scope }]
          : [];
      })
    : view?.kind === 'denied' && !all
      ? [...new Set(grants)].map((scope) => ({ id: scope, name: scope, scope }))
      : undefined;

  return (
    <fieldset
      className="space-y-2 rounded-lg border p-3"
      disabled={disabled || grants.length === 0}
    >
      <legend className="px-1 font-semibold">Phạm vi {labels.name}</legend>
      {grants.length === 0 ? (
        <p>Bạn không có phạm vi để gán.</p>
      ) : (
        <>
          {all && (
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={allSelected}
                onChange={(event) => onChange(event.target.checked ? ['*'] : [])}
              />
              {labels.all}
            </label>
          )}
          <p role="status">
            {value.length === 0
              ? 'Giữ nguyên'
              : allSelected
                ? labels.all
                : `Đã chọn ${value.length} ${labels.name}`}
          </p>
          {value.length >= MAX_SCOPES_PER_FIELD && (
            <p>
              Chỉ được chọn tối đa {MAX_SCOPES_PER_FIELD} {labels.name}.
            </p>
          )}
          {!page && !allSelected && (
            <button type="button" className="btn-secondary" onClick={() => loadPage(1)}>
              Chọn {labels.name}
            </button>
          )}
          {!!page && !allSelected && (
            <>
              {!view && <p role="status">Đang tải {labels.name}…</p>}
              {view?.kind === 'denied' && (
                <p role="alert">
                  Bạn không có quyền xem tên {labels.name}. Danh sách lựa chọn dùng mã phạm vi được
                  cấp.
                </p>
              )}
              {view?.kind === 'failed' && (
                <div className="space-y-2">
                  <p role="alert">Không tải được danh sách {labels.name}.</p>
                  <button type="button" className="btn-secondary" onClick={() => loadPage(page)}>
                    Thử tải lại
                  </button>
                </div>
              )}
              {choices && choices.length === 0 && <p>Trang này không có {labels.name} để chọn.</p>}
              {choices?.map(({ id, name, scope }) => (
                <label key={id} className="flex items-center gap-2 break-words">
                  <input
                    type="checkbox"
                    checked={value.includes(scope)}
                    disabled={value.length >= MAX_SCOPES_PER_FIELD && !value.includes(scope)}
                    onChange={(event) =>
                      onChange(
                        event.target.checked
                          ? [...value, scope]
                          : value.filter((entry) => entry !== scope)
                      )
                    }
                  />
                  {name}
                </label>
              ))}
              {data && data.total > PAGE_SIZE && (
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    className="btn-secondary"
                    disabled={page <= 1}
                    onClick={() => loadPage(page - 1)}
                  >
                    Trang trước
                  </button>
                  <span>Trang {page}</span>
                  <button
                    type="button"
                    className="btn-secondary"
                    disabled={page * PAGE_SIZE >= data.total || page >= PAGE_CAP}
                    onClick={() => loadPage(page + 1)}
                  >
                    Trang sau
                  </button>
                </div>
              )}
            </>
          )}
          {value.length > 0 && (
            <button type="button" className="btn-secondary" onClick={() => onChange([])}>
              Giữ nguyên phạm vi {labels.name}
            </button>
          )}
        </>
      )}
    </fieldset>
  );
}
