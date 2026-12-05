'use client';

import React, { useEffect, useRef, useState } from 'react';
import type { ImportRowStatus } from '@shipde/contracts';
import { asImportRequestError } from './api';
import {
  detailErrorMessage,
  fetchImportRows,
  latestOnly,
  type RowFilter,
  type RowIssueView,
  type RowPage,
} from './detail-api';
import type { ImportRequestError, UploadOwner } from './import-state';
import { FOCUS_RING, Notice } from './ImportFeedback';
import { lockIfDenied } from './upload-store';

const FILTERS: Array<[RowFilter, string]> = [
  ['ALL', 'Tất cả'],
  ['ERROR', 'Lỗi chặn'],
  ['WARNING', 'Cảnh báo'],
  ['VALID', 'Hợp lệ'],
];
const ROW_STATUS: Record<ImportRowStatus, { label: string; badge: string }> = {
  VALID: { label: 'Hợp lệ', badge: 'badge-ok' },
  ERROR: { label: 'Lỗi chặn', badge: 'badge-risk' },
  WARNING: { label: 'Cảnh báo', badge: 'badge-warn' },
};
const SEVERITY: Record<RowIssueView['severity'], string> = {
  BLOCKING: 'Chặn',
  WARNING: 'Cảnh báo',
};

/** An answer tagged with the request it belongs to; any other request shows as loading. */
type RowsView = { key: string } & (
  | { kind: 'ready'; page: RowPage }
  | { kind: 'error'; error: ImportRequestError }
);

/** AC-COM-04-10e: filtered, paged row results; only the latest request may render (D-B1c-4). */
export function ImportRows({
  id,
  owner,
  refreshKey,
}: {
  id: string;
  owner: UploadOwner;
  refreshKey: number;
}) {
  const [filter, setFilter] = useState<RowFilter>('ALL');
  const [page, setPage] = useState(1);
  const [attempt, setAttempt] = useState(0);
  const [answer, setAnswer] = useState<RowsView | null>(null);
  // Paging uses the last page that arrived, so a pending request does not reset the pager.
  const [lastPage, setLastPage] = useState<RowPage | null>(null);
  const guard = useRef(latestOnly());
  // Every input of the current request; a refresh or retry makes a new one.
  const key = `${id}|${owner.token}|${filter}|${page}|${refreshKey}|${attempt}`;

  useEffect(() => {
    const loads = guard.current;
    const ticket = loads.next();
    fetchImportRows(owner.token, id, filter, page)
      .then((loaded) => {
        if (!loads.isLatest(ticket)) return;
        setAnswer({ key, kind: 'ready', page: loaded });
        setLastPage(loaded);
      })
      .catch((thrown) => {
        const error = asImportRequestError(thrown);
        if (!loads.isLatest(ticket) || lockIfDenied(owner, error)) return;
        setAnswer({ key, kind: 'error', error });
      });
    return loads.cancel;
  }, [id, owner, filter, page, key]);

  const view = answer?.key === key ? answer : null;
  const loading = view === null;
  const pages = lastPage ? Math.max(1, Math.ceil(lastPage.total / lastPage.limit)) : 1;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="text-sm font-semibold">Kết quả từng dòng</h3>
        <label className="flex items-center gap-2 text-sm">
          <span>Lọc theo trạng thái</span>
          <select
            data-testid="import-rows-filter"
            className={`modern-input ${FOCUS_RING}`}
            value={filter}
            onChange={(e) => {
              setFilter(e.target.value as RowFilter);
              setPage(1);
            }}
          >
            {FILTERS.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
      </div>
      {loading && (
        <p role="status" className="text-sm text-[var(--text-secondary)]">
          Đang tải kết quả từng dòng…
        </p>
      )}
      {view?.kind === 'error' && (
        <Notice
          testId="import-rows-error"
          title={detailErrorMessage(view.error, 'tải được kết quả từng dòng')}
          correlationId={view.error.correlationId}
          onRetry={() => setAttempt((n) => n + 1)}
        />
      )}
      {view?.kind === 'ready' && view.page.rows.length === 0 && (
        <p data-testid="import-rows-empty" className="text-sm text-[var(--text-secondary)]">
          Không có dòng nào khớp bộ lọc này.
        </p>
      )}
      {view?.kind === 'ready' && view.page.rows.length > 0 && <RowsTable page={view.page} />}
      <div className="flex items-center justify-end gap-3 text-sm">
        <span data-testid="import-rows-page" className="tabular-nums">
          Trang {page} / {pages}
        </span>
        <button
          type="button"
          className={`btn-secondary ${FOCUS_RING}`}
          disabled={loading || page <= 1}
          onClick={() => setPage((p) => p - 1)}
        >
          Trang trước
        </button>
        <button
          type="button"
          className={`btn-secondary ${FOCUS_RING}`}
          disabled={loading || page >= pages}
          onClick={() => setPage((p) => p + 1)}
        >
          Trang sau
        </button>
      </div>
    </div>
  );
}

function RowsTable({ page }: { page: RowPage }) {
  return (
    <div className="overflow-x-auto">
      <table data-testid="import-rows-table" className="w-full text-left text-sm">
        <thead className="text-xs text-[var(--text-muted)]">
          <tr className="border-b border-[var(--border-subtle)]">
            {['Dòng', 'Trạng thái', 'Vấn đề'].map((h) => (
              <th key={h} scope="col" className="py-2 pr-3 font-medium">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {page.rows.map((row) => (
            <tr
              key={row.id}
              data-testid="import-row"
              className="border-b border-[var(--border-subtle)] align-top"
            >
              <td className="py-2 pr-3 tabular-nums">{row.row_number}</td>
              <td className="py-2 pr-3">
                <span className={ROW_STATUS[row.status].badge}>{ROW_STATUS[row.status].label}</span>
              </td>
              <td className="py-2 pr-3">
                {row.issues.length === 0 ? (
                  <span className="text-[var(--text-muted)]">Không có</span>
                ) : (
                  <ul className="space-y-1">
                    {row.issues.map((issue, i) => (
                      <li key={`${issue.code}-${i}`} data-testid="import-row-issue">
                        <span
                          className={issue.severity === 'BLOCKING' ? 'badge-risk' : 'badge-warn'}
                        >
                          {SEVERITY[issue.severity]}
                        </span>{' '}
                        {issue.field && <span className="font-mono">{issue.field}</span>}{' '}
                        <span className="font-mono text-[var(--text-secondary)]">{issue.code}</span>
                        <p>{issue.message}</p>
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
  );
}
