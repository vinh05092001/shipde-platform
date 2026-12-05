'use client';

import { useEffect, useRef, useState } from 'react';
import {
  COLUMN_LABELS,
  SAVED_VIEWS_PATH,
  WAREHOUSE_COLUMNS,
  readSavedView,
  readSavedViews,
  savedViewInput,
  type WarehouseColumn,
  type WarehouseSavedView,
} from './saved-views';
import type { WarehouseListQuery } from './list-query';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
const INPUT =
  'min-h-10 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-card)] px-3 text-sm focus-visible:outline-2 focus-visible:outline-[var(--primary)]';
const INITIAL_COLUMNS = WAREHOUSE_COLUMNS.filter(
  (column) => column !== 'created_at' && column !== 'updated_at'
);

export function WarehouseSavedViews({
  token,
  query,
  columns,
  onColumnsChange,
  onApply,
  onSessionExpired,
}: {
  token: string;
  query: WarehouseListQuery;
  columns: WarehouseColumn[] | null;
  onColumnsChange: (columns: WarehouseColumn[] | null) => void;
  onApply: (view: WarehouseSavedView) => void;
  onSessionExpired: () => void;
}) {
  const [views, setViews] = useState<WarehouseSavedView[] | null>(null);
  const [selected, setSelected] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);

  async function request(
    fallback: string,
    path: string,
    init: RequestInit,
    onSuccess: (body: unknown) => boolean
  ) {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setNotice('');
    setError('');
    try {
      const response = await fetch(`${API_BASE}${SAVED_VIEWS_PATH}${path}`, {
        ...init,
        signal: controller.signal,
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${token}`,
          ...init.headers,
        },
      });
      if (controller.signal.aborted) return;
      if (localStorage.getItem('shipde_token') !== token) {
        setError('Tài khoản đã thay đổi ở tab khác. Tải lại trang để tiếp tục.');
        return;
      }
      if (response.status === 401) {
        onSessionExpired();
        return;
      }
      if (response.status === 403) {
        setError('Bạn không có quyền sử dụng chế độ xem của tài khoản này.');
        return;
      }
      const body: unknown = response.status === 204 ? null : await response.json();
      if (
        !controller.signal.aborted &&
        !(localStorage.getItem('shipde_token') === token && response.ok && onSuccess(body))
      )
        setError(fallback);
    } catch {
      if (!controller.signal.aborted) setError(fallback);
    } finally {
      if (!controller.signal.aborted) {
        pending.current = null;
        setBusy(false);
      }
    }
  }

  const load = () =>
    request('Không tải được chế độ xem. Hãy thử lại.', '', {}, (body) => {
      const result = readSavedViews(body);
      if (!result) return false;
      setViews(result);
      return true;
    });
  const apply = () =>
    request(
      'Không áp dụng được chế độ xem. Danh sách vẫn giữ nguyên.',
      `/${selected}`,
      {},
      (body) => {
        const view = readSavedView(body);
        if (!view || view.id !== selected) return false;
        onApply(view);
        setNotice(`Đã áp dụng “${view.name}”.`);
        return true;
      }
    );
  const remove = () =>
    request('Không xóa được chế độ xem. Hãy thử lại.', `/${selected}`, { method: 'DELETE' }, () => {
      setViews((current) => current?.filter((view) => view.id !== selected) ?? null);
      setSelected('');
      setNotice('Đã xóa chế độ xem đã lưu.');
      return true;
    });
  const shown = columns ?? INITIAL_COLUMNS;
  const save = () =>
    request(
      'Không lưu được chế độ xem. Hãy kiểm tra tên rồi thử lại. Danh sách vẫn giữ nguyên.',
      '',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(savedViewInput(name, query, shown)),
      },
      (body) => {
        const view = readSavedView(body);
        if (!view) return false;
        setViews((current) => [view, ...(current ?? []).filter((item) => item.id !== view.id)]);
        setSelected(view.id);
        setName('');
        setNotice(`Đã lưu “${view.name}”.`);
        return true;
      }
    );

  return (
    <details
      className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4 text-[var(--text-primary)]"
      onToggle={(event) => {
        if (event.currentTarget.open && !views && !error) void load();
      }}
    >
      <summary className="cursor-pointer text-sm font-semibold">Chế độ xem và cột hiển thị</summary>
      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <div className="space-y-3">
          <label className="block space-y-1 text-sm">
            <span>Chế độ xem đã lưu</span>
            <select
              className={INPUT}
              value={selected}
              disabled={busy || !views?.length}
              onChange={(event) => setSelected(event.target.value)}
            >
              <option value="">{views?.length ? 'Chọn chế độ xem' : 'Chưa có chế độ xem'}</option>
              {views?.map((view) => (
                <option key={view.id} value={view.id}>
                  {view.name}
                </option>
              ))}
            </select>
          </label>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className="btn-secondary"
              disabled={!selected || busy}
              onClick={apply}
            >
              Áp dụng
            </button>
            <button
              type="button"
              className="btn-secondary"
              disabled={!selected || busy}
              onClick={remove}
            >
              Xóa chế độ xem
            </button>
            {!views && error && (
              <button type="button" className="btn-secondary" disabled={busy} onClick={load}>
                Tải lại chế độ xem
              </button>
            )}
          </div>
          <form
            className="space-y-2"
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
          >
            <label className="block space-y-1 text-sm">
              <span>Tên chế độ xem mới</span>
              <input
                className={INPUT}
                maxLength={320}
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </label>
            <button type="submit" className="btn-primary" disabled={busy || !views || !name.trim()}>
              Lưu chế độ xem
            </button>
          </form>
        </div>
        <fieldset className="min-w-0 space-y-2">
          <legend className="mb-2 text-sm font-semibold">Cột hiển thị</legend>
          <div className="grid gap-2 sm:grid-cols-2">
            {WAREHOUSE_COLUMNS.map((column) => {
              const checked = shown.includes(column);
              return (
                <label key={column} className="flex min-h-8 items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={busy || (checked && shown.length === 1)}
                    onChange={() =>
                      onColumnsChange(
                        checked ? shown.filter((entry) => entry !== column) : [...shown, column]
                      )
                    }
                  />
                  {COLUMN_LABELS[column]}
                </label>
              );
            })}
          </div>
          <button
            type="button"
            className="btn-secondary"
            disabled={busy || !columns}
            onClick={() => onColumnsChange(null)}
          >
            Hiển thị mặc định
          </button>
        </fieldset>
      </div>
      {busy && (
        <p role="status" className="mt-3 text-sm">
          Đang xử lý chế độ xem…
        </p>
      )}
      {notice && (
        <p role="status" className="mt-3 text-sm">
          {notice}
        </p>
      )}
      {error && (
        <p role="alert" className="mt-3 text-sm text-[var(--danger-text)]">
          {error}
        </p>
      )}
    </details>
  );
}
