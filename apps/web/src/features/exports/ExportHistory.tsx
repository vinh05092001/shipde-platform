'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { ExportResource } from '@shipde/contracts';
import { storedSessionToken } from '@/features/branch-activity/api';
import { useStoredSessionToken } from '@/features/branch-activity/useBranchActivity';
import { isExportRequestError, listExportHistory, loadPermissionCodes } from './api';
import { ExportHistoryTable } from './ExportHistoryTable';
import { type ExportHistoryPage, resourceLabels } from './export-history';
import { UserExportButton } from './UserExportLauncher';
import { WarehouseExportButton } from './WarehouseExportLauncher';

const resourcePermissions = {
  users: 'iam:manage_users',
  warehouses: 'iam:shop_config',
  audit_logs: 'audit:view',
} satisfies Record<ExportResource, string>;
const resources = Object.keys(resourcePermissions) as ExportResource[];

type ResourceFilter = ExportResource | '';
type LoadError = 'session' | 'forbidden' | 'cursor' | 'unavailable';

function classify(error: unknown): LoadError {
  const status = isExportRequestError(error) ? error.status : undefined;
  if (status === 401) return 'session';
  if (status === 403) return 'forbidden';
  if (status === 400) return 'cursor';
  return 'unavailable';
}

function HistoryResults({ resource, token }: { resource: ResourceFilter; token: string }) {
  const [page, setPage] = useState<ExportHistoryPage | null>(null);
  const [error, setError] = useState<LoadError | null>(null);
  const [moreError, setMoreError] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [reload, setReload] = useState(0);
  const active = useRef<AbortController | null>(null);

  useEffect(() => {
    const request = new AbortController();
    const isCurrent = () => !request.signal.aborted && storedSessionToken() === token;
    if (!isCurrent()) return;
    listExportHistory(resource, null, request.signal).then(
      (result) => {
        if (isCurrent()) setPage(result);
      },
      (failure: unknown) => {
        if (isCurrent()) setError(classify(failure));
      }
    );
    return () => {
      request.abort();
      active.current?.abort();
    };
  }, [reload, resource, token]);

  const refresh = () => {
    setPage(null);
    setError(null);
    setMoreError(false);
    setReload((version) => version + 1);
  };

  const more = async () => {
    if (!page?.nextCursor || active.current || storedSessionToken() !== token) return;
    const request = new AbortController();
    active.current = request;
    setLoadingMore(true);
    setMoreError(false);
    const isCurrent = () => !request.signal.aborted && storedSessionToken() === token;
    try {
      const next = await listExportHistory(resource, page.nextCursor, request.signal);
      if (!isCurrent()) return;
      const unique = new Map(page.items.map((item) => [item.id, item]));
      for (const item of next.items) unique.set(item.id, item);
      setPage({
        items: [...unique.values()],
        nextCursor: next.nextCursor === page.nextCursor ? null : next.nextCursor,
      });
    } catch (failure) {
      if (!isCurrent()) return;
      const reason = classify(failure);
      if (reason === 'unavailable') {
        setMoreError(true);
      } else {
        setPage(null);
        setError(reason);
      }
    } finally {
      active.current = null;
      if (isCurrent()) setLoadingMore(false);
    }
  };

  if (error === 'session')
    return <p role="alert">Phiên làm việc đã hết hạn. Vui lòng đăng nhập lại.</p>;
  if (error === 'forbidden')
    return (
      <p role="alert">
        {resource
          ? 'Bạn không có quyền xem lịch sử cho loại dữ liệu này.'
          : 'Bạn không có quyền xem lịch sử xuất dữ liệu.'}
      </p>
    );
  if (error)
    return (
      <div className="space-y-3">
        <p role="alert">
          {error === 'cursor'
            ? 'Trang tiếp theo không còn hợp lệ. Tải lại từ đầu.'
            : 'Không tải được lịch sử xuất dữ liệu.'}
        </p>
        <button type="button" className="btn-secondary" onClick={refresh}>
          Tải lại lịch sử
        </button>
      </div>
    );
  if (!page) return <p role="status">Đang tải lịch sử xuất dữ liệu…</p>;
  if (!page.items.length)
    return (
      <div
        role="status"
        className="rounded-lg border border-dashed border-slate-300 p-6 text-center"
      >
        {resource ? 'Không có lượt xuất cho loại dữ liệu này.' : 'Chưa có lượt xuất dữ liệu.'}
      </div>
    );
  return (
    <div className="space-y-3">
      <ExportHistoryTable items={page.items} token={token} />
      {moreError && <p role="alert">Không tải được các lượt xuất tiếp theo.</p>}
      {page.nextCursor && (
        <button
          type="button"
          className="btn-secondary"
          disabled={loadingMore}
          onClick={() => void more()}
        >
          {loadingMore ? 'Đang tải thêm…' : moreError ? 'Thử tải thêm' : 'Tải thêm'}
        </button>
      )}
    </div>
  );
}

function SignedInHistory({ token }: { token: string }) {
  const [permissions, setPermissions] = useState<string[]>([]);
  const [resource, setResource] = useState<ResourceFilter>('');
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => setRevision((value) => value + 1), []);

  useEffect(() => {
    const request = new AbortController();
    loadPermissionCodes(request.signal).then(
      (codes) => {
        if (!request.signal.aborted && storedSessionToken() === token) setPermissions(codes);
      },
      () => undefined
    );
    return () => request.abort();
  }, [token]);

  const options = resources.filter((item) => permissions.includes(resourcePermissions[item]));
  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <label className="flex min-w-48 flex-col gap-1.5 text-sm font-medium">
          Loại dữ liệu
          <select
            className="rounded-md border border-slate-300 bg-white px-3 py-2"
            value={resource}
            onChange={(event) => setResource(event.target.value as ResourceFilter)}
          >
            <option value="">Tất cả dữ liệu</option>
            {options.map((item) => (
              <option key={item} value={item}>
                {resourceLabels[item]}
              </option>
            ))}
          </select>
        </label>
        <div className="flex flex-wrap gap-2">
          {/* The history refreshes as soon as an export job exists, and again on close. */}
          {options.includes('users') && <UserExportButton onClose={refresh} onExported={refresh} />}
          {options.includes('warehouses') && (
            <WarehouseExportButton onClose={refresh} onExported={refresh} />
          )}
        </div>
      </div>
      <HistoryResults key={`${resource}:${revision}`} resource={resource} token={token} />
    </>
  );
}

export function ExportHistory() {
  const token = useStoredSessionToken();
  return (
    <section
      aria-labelledby="export-history-title"
      className="min-w-0 space-y-5 rounded-xl border border-slate-200 bg-white p-4 sm:p-6"
    >
      <h1 id="export-history-title" className="text-xl font-semibold text-slate-900">
        Lịch sử xuất dữ liệu
      </h1>
      {token ? (
        <SignedInHistory token={token} key={token} />
      ) : (
        <p role="status">Vui lòng đăng nhập để xem lịch sử xuất dữ liệu.</p>
      )}
    </section>
  );
}
