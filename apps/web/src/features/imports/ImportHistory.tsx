'use client';

import React, { useEffect, useState } from 'react';
import type { ImportTemplateType } from '@shipde/contracts';
import { asImportRequestError } from './api';
import {
  HISTORY_LIMIT,
  historyErrorMessage,
  type ImportHistoryItem,
  type ImportHistoryPage,
  listBranchImports,
  loadImportAccess,
} from './history-api';
import {
  IMPORT_STATUS_META,
  IMPORT_TEMPLATE_LABEL,
  type ImportRequestError,
  type UploadOwner,
} from './import-state';
import { FOCUS_RING, Notice } from './ImportFeedback';
import { lockForOwner, useUploadSnapshot } from './upload-store';

type HistoryView =
  | { kind: 'loading' }
  | { kind: 'ready'; page: ImportHistoryPage }
  | { kind: 'error'; error: ImportRequestError };

const CREATED_AT = new Intl.DateTimeFormat('vi-VN', {
  dateStyle: 'short',
  timeStyle: 'short',
  timeZone: 'Asia/Ho_Chi_Minh',
});

type Loaded = HistoryView | { kind: 'denied'; status: 401 | 403; error?: ImportRequestError };

/** The pre-gate, then the list (D-B1b-1, D-B1b-3); never throws. */
async function loadHistory(
  token: string,
  offset: number,
  templateType: ImportTemplateType
): Promise<Loaded> {
  const access = await loadImportAccess(token);
  if (access.answer === 'session') return { kind: 'denied', status: 401, error: access.error };
  if (access.answer === 'forbidden') return { kind: 'denied', status: 403, error: access.error };
  if (access.answer === 'unavailable') return { kind: 'error', error: access.error };
  try {
    return { kind: 'ready', page: await listBranchImports(token, offset, templateType) };
  } catch (thrown) {
    const error = asImportRequestError(thrown);
    if (error.status === 401 || error.status === 403)
      return { kind: 'denied', status: error.status, error };
    return { kind: 'error', error };
  }
}

/** AC-COM-04-10a: the pre-gate, then the latest branch imports (D-B1b-1 to D-B1b-4). */
export function ImportHistory({
  onOpen,
  refreshKey = 0,
  templateType,
}: {
  onOpen: (id: string) => void;
  refreshKey?: number;
  templateType: ImportTemplateType;
}) {
  const label = IMPORT_TEMPLATE_LABEL[templateType];
  const { owner, outcome } = useUploadSnapshot();
  const [cursor, setCursor] = useState({ owner, outcome, offset: 0 });
  const offset = cursor.owner === owner && cursor.outcome === outcome ? cursor.offset : 0;
  const [result, setResult] = useState<{
    owner: UploadOwner;
    offset: number;
    view: HistoryView;
  } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const view: HistoryView =
    result && result.owner === owner && result.offset === offset
      ? result.view
      : { kind: 'loading' };
  const pageNumber = 1 + offset / HISTORY_LIMIT;
  const known =
    result && result.owner === owner && result.view.kind === 'ready' ? result.view.page : null;
  const pageCount = Math.max(pageNumber, Math.ceil((known?.total ?? 0) / HISTORY_LIMIT));
  const hasPrevious = offset > 0;
  const hasNext = view.kind === 'ready' && offset + HISTORY_LIMIT < view.page.total;

  // Reloads for a new session, after an upload answer (`outcome`), promotion (`refreshKey`) and on retry (`attempt`).
  // Only the latest load may update the view; a rerun or an unmount makes the previous one stale.
  useEffect(() => {
    if (!owner) return lockForOwner(null, { kind: 'session' });
    void [outcome, attempt, refreshKey]; // Reload triggers only.
    let live = true;
    void loadHistory(owner.token, offset, templateType).then((loaded) => {
      if (!live) return;
      if (loaded.kind !== 'denied') return setResult({ owner, offset, view: loaded });
      const kind = loaded.status === 401 ? 'session' : 'forbidden';
      lockForOwner(owner, { kind, correlationId: loaded.error?.correlationId });
    });
    return () => {
      live = false;
    };
  }, [owner, outcome, attempt, refreshKey, offset, templateType]);

  return (
    <section
      aria-labelledby="import-history-heading"
      data-testid="import-history"
      className="space-y-3 border-t border-[var(--border-subtle)] pt-4"
    >
      <h2 id="import-history-heading" className="text-base font-semibold">
        Lịch sử nhập {label}
      </h2>
      {view.kind === 'loading' && (
        <p role="status" className="text-sm text-[var(--text-secondary)]">
          Đang tải lịch sử nhập…
        </p>
      )}
      {view.kind === 'error' && (
        <Notice
          testId="import-history-error"
          title={historyErrorMessage(view.error, 'tải được lịch sử nhập')}
          correlationId={view.error.correlationId}
          onRetry={() => {
            if (owner) setResult({ owner, offset, view: { kind: 'loading' } });
            setAttempt((n) => n + 1);
          }}
        />
      )}
      {view.kind === 'ready' && view.page.items.length === 0 && offset === 0 && (
        <div data-testid="import-history-empty" className="space-y-1 text-sm">
          <p className="font-medium">Chưa có lượt nhập {label} nào.</p>
          <p className="text-[var(--text-secondary)]">
            Bước tiếp theo: tải tệp mẫu CSV ở trên, điền dữ liệu {label}, rồi chọn tệp để tải lên
            kiểm tra.
          </p>
        </div>
      )}
      {view.kind === 'ready' && view.page.items.length === 0 && offset > 0 && (
        <p className="text-sm text-[var(--text-secondary)]">Trang này không còn lượt nhập.</p>
      )}
      {view.kind === 'ready' && view.page.items.length > 0 && (
        <HistoryTable items={view.page.items} onOpen={onOpen} />
      )}
      {(offset > 0 || pageCount > 1) && (
        <nav
          aria-label="Phân trang lịch sử nhập"
          className="flex flex-wrap items-center justify-end gap-2 text-sm"
        >
          <p role="status">
            Trang {pageNumber} / {pageCount}
          </p>
          <button
            type="button"
            className={`btn-secondary aria-disabled:cursor-not-allowed aria-disabled:opacity-50 ${FOCUS_RING}`}
            aria-disabled={!hasPrevious || view.kind === 'loading'}
            onClick={() =>
              hasPrevious &&
              view.kind !== 'loading' &&
              setCursor({ owner, outcome, offset: offset - HISTORY_LIMIT })
            }
          >
            Trang trước
          </button>
          <button
            type="button"
            className={`btn-secondary aria-disabled:cursor-not-allowed aria-disabled:opacity-50 ${FOCUS_RING}`}
            aria-disabled={!hasNext}
            onClick={() => hasNext && setCursor({ owner, outcome, offset: offset + HISTORY_LIMIT })}
          >
            Trang sau
          </button>
        </nav>
      )}
    </section>
  );
}

function HistoryTable({
  items,
  onOpen,
}: {
  items: readonly ImportHistoryItem[];
  onOpen: (id: string) => void;
}) {
  const headers = [
    'Tệp',
    'Phiên bản',
    'Trạng thái',
    'Tổng',
    'Hợp lệ',
    'Lỗi chặn',
    'Cảnh báo',
    'Tạo lúc',
    'Chi tiết',
  ];
  return (
    <div className="overflow-x-auto">
      <table data-testid="import-history-table" className="w-full text-left text-sm">
        <thead className="text-xs text-[var(--text-muted)]">
          <tr className="border-b border-[var(--border-subtle)]">
            {headers.map((h, index) => (
              <th
                key={h}
                scope="col"
                className={`py-2 pr-3 font-medium ${index === 0 || index === 2 || index === 8 ? '' : 'hidden sm:table-cell'}`}
              >
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {items.map((item) => {
            const meta = IMPORT_STATUS_META[item.status];
            const counts = [item.total_rows, item.valid_rows, item.error_rows, item.warning_rows];
            return (
              <tr
                key={item.id}
                data-testid="import-history-row"
                className="border-b border-[var(--border-subtle)]"
              >
                <td className="py-2 pr-3 font-mono">
                  <span className="block max-w-24 truncate sm:max-w-xs" title={item.file_name}>
                    {item.file_name}
                  </span>
                </td>
                <td className="hidden py-2 pr-3 tabular-nums sm:table-cell">{item.revision}</td>
                <td className="py-2 pr-3">
                  <span className={`${meta.badge} whitespace-nowrap`}>{meta.label}</span>
                </td>
                {counts.map((value, i) => (
                  <td key={headers[i + 3]} className="hidden py-2 pr-3 tabular-nums sm:table-cell">
                    {value}
                  </td>
                ))}
                <td className="hidden py-2 pr-3 tabular-nums sm:table-cell">
                  {CREATED_AT.format(new Date(item.created_at))}
                </td>
                <td className="py-2 pr-3">
                  {/* D-B1c-1: opens this import's detail and row results. */}
                  <button
                    type="button"
                    data-testid="import-history-open"
                    className={`btn-secondary whitespace-nowrap ${FOCUS_RING}`}
                    onClick={() => onOpen(item.id)}
                  >
                    Chi tiết
                  </button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
