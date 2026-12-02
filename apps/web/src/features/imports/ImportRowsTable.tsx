'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { isImportRequestError, listBranchImportRows, toImportRequestError } from './api';
import {
  IMPORT_ROWS_LIMIT,
  createStaleGuard,
  getIssueSeverityDisplay,
  getRowStatusDisplay,
  isPendingImportStatus,
  mapRequestErrorMessage,
  type ImportRequestError,
  type RowStatusFilter,
  type SafeImportRow,
} from './import-state';
import { ErrorNotice, FOCUS_RING, StatusBadge } from './ImportFeedback';

const FILTER_TABS: readonly { value: RowStatusFilter; label: string }[] = [
  { value: '', label: 'Tất cả' },
  { value: 'ERROR', label: 'Lỗi' },
  { value: 'WARNING', label: 'Cảnh báo' },
  { value: 'VALID', label: 'Hợp lệ' },
];

export interface ImportRowsTableProps {
  importId: string;
  importStatus: string;
  refreshToken: number;
  onForbidden: (error: ImportRequestError) => void;
  onUnauthorized: (error: ImportRequestError) => void;
}

export function ImportRowsTable({
  importId,
  importStatus,
  refreshToken,
  onForbidden,
  onUnauthorized,
}: ImportRowsTableProps) {
  const [statusFilter, setStatusFilter] = useState<RowStatusFilter>('');
  const [page, setPage] = useState(1);
  const [rows, setRows] = useState<SafeImportRow[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<ImportRequestError | null>(null);

  const staleGuardRef = useRef(createStaleGuard());

  const fetchRows = useCallback(
    async (targetImportId: string, targetFilter: RowStatusFilter, targetPage: number) => {
      const seq = staleGuardRef.current.next();
      setLoading(true);
      setError(null);
      try {
        const res = await listBranchImportRows(targetImportId, {
          status: targetFilter,
          page: targetPage,
          limit: IMPORT_ROWS_LIMIT,
        });
        if (!staleGuardRef.current.isLatest(seq)) return;
        setRows(res.rows);
        setTotal(res.total);
      } catch (err) {
        const problem = isImportRequestError(err) ? err : toImportRequestError(undefined, null);
        if (problem.status === 403) {
          staleGuardRef.current.invalidate();
          onForbidden(problem);
          return;
        }
        if (problem.status === 401) {
          staleGuardRef.current.invalidate();
          onUnauthorized(problem);
          return;
        }
        if (!staleGuardRef.current.isLatest(seq)) return;
        setError(problem);
      } finally {
        if (staleGuardRef.current.isLatest(seq)) {
          setLoading(false);
        }
      }
    },
    [onForbidden, onUnauthorized]
  );

  useEffect(() => {
    const guard = staleGuardRef.current;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- fetch rows when import, filter, page, or refresh changes
    void fetchRows(importId, statusFilter, page);
    return () => {
      guard.invalidate();
    };
  }, [importId, statusFilter, page, refreshToken, fetchRows]);

  const totalPages = Math.max(1, Math.ceil(total / IMPORT_ROWS_LIMIT));

  const handleTabClick = (nextFilter: RowStatusFilter) => {
    if (nextFilter === statusFilter) return;
    setStatusFilter(nextFilter);
    setPage(1);
  };

  return (
    <section aria-labelledby="import-rows-heading" className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3
            id="import-rows-heading"
            className="text-base font-semibold text-[var(--text-primary)]"
          >
            Kết quả kiểm tra từng dòng
          </h3>
          <p className="text-xs text-[var(--text-muted)]">
            Chỉ hiển thị dòng, mã định danh và thông báo lỗi/cảnh báo; dữ liệu gốc trong tệp không
            được hiển thị trên màn hình.
          </p>
        </div>

        <div role="tablist" aria-label="Lọc kết quả từng dòng" className="flex flex-wrap gap-2">
          {FILTER_TABS.map((tab) => {
            const active = statusFilter === tab.value;
            return (
              <button
                key={tab.value || 'ALL'}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => handleTabClick(tab.value)}
                className={
                  active
                    ? `min-h-10 rounded-lg border border-[var(--primary)] bg-[var(--primary-subtle)] px-4 py-2 text-sm font-semibold text-[var(--primary)] ${FOCUS_RING}`
                    : `btn-secondary ${FOCUS_RING}`
                }
              >
                {tab.label}
              </button>
            );
          })}
        </div>
      </div>

      {error && (
        <ErrorNotice
          testId="import-rows-error"
          message={mapRequestErrorMessage(error, 'rows')}
          correlationId={error.correlationId}
          onRetry={() => void fetchRows(importId, statusFilter, page)}
        />
      )}

      {loading && (
        <div aria-busy="true" data-testid="import-rows-loading" className="space-y-2 py-4">
          <div className="h-10 w-full animate-pulse rounded bg-[var(--bg-subtle)]" />
          <div className="h-10 w-full animate-pulse rounded bg-[var(--bg-subtle)]" />
        </div>
      )}

      {!loading && !error && rows.length === 0 && (
        <div
          data-testid="import-rows-empty"
          className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-6 text-center text-sm text-[var(--text-secondary)]"
        >
          {isPendingImportStatus(importStatus)
            ? 'Đang kiểm tra dữ liệu tệp, chưa có kết quả từng dòng. Nhấn Làm mới ở phần chi tiết để cập nhật.'
            : 'Không có dòng nào phù hợp với bộ lọc hiện tại.'}
        </div>
      )}

      {!loading && !error && rows.length > 0 && (
        <div className="overflow-x-auto">
          <table data-testid="import-rows-table" className="modern-table">
            <thead>
              <tr>
                <th scope="col">Dòng</th>
                <th scope="col">Trạng thái</th>
                <th scope="col">Mã định danh</th>
                <th scope="col">Vấn đề</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id}>
                  <td className="tabular-nums font-medium">{row.row_number}</td>
                  <td>
                    <StatusBadge display={getRowStatusDisplay(row.status)} />
                  </td>
                  <td className="font-mono text-xs text-[var(--text-secondary)]">
                    {row.scope_identifier ?? '—'}
                  </td>
                  <td>
                    {row.issues.length === 0 ? (
                      <span className="text-sm text-[var(--text-muted)]">Không có vấn đề</span>
                    ) : (
                      <ul className="space-y-2">
                        {row.issues.map((issue, idx) => (
                          <li
                            key={`${row.id}-${issue.code}-${idx}`}
                            className="flex flex-wrap items-center gap-2 text-sm"
                          >
                            <StatusBadge display={getIssueSeverityDisplay(issue.severity)} />
                            {issue.field && (
                              <span className="font-mono text-xs text-[var(--text-secondary)]">
                                {issue.field}
                              </span>
                            )}
                            <span className="font-mono text-xs font-semibold text-[var(--text-primary)]">
                              {issue.code}
                            </span>
                            <span className="text-[var(--text-primary)]">{issue.message}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {!error && total > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 pt-2 text-sm text-[var(--text-secondary)]">
          <span className="tabular-nums">
            Trang {page} / {totalPages} (tổng {total} dòng)
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              data-testid="import-rows-prev"
              className={`btn-secondary ${FOCUS_RING}`}
              disabled={loading || page <= 1}
              onClick={() => setPage((current) => Math.max(1, current - 1))}
            >
              Trang trước
            </button>
            <button
              type="button"
              data-testid="import-rows-next"
              className={`btn-secondary ${FOCUS_RING}`}
              disabled={loading || page >= totalPages}
              onClick={() => setPage((current) => Math.min(totalPages, current + 1))}
            >
              Trang sau
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
