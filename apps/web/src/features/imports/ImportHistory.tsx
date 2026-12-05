'use client';

import React, { useEffect, useState } from 'react';
import { asImportRequestError } from './api';
import {
  historyErrorMessage,
  type ImportHistoryItem,
  listBranchImports,
  loadImportAccess,
} from './history-api';
import { IMPORT_STATUS_META, type ImportRequestError } from './import-state';
import { FOCUS_RING, Notice } from './ImportFeedback';
import { lockForOwner, useUploadSnapshot } from './upload-store';

type HistoryView =
  | { kind: 'loading' }
  | { kind: 'ready'; items: readonly ImportHistoryItem[] }
  | { kind: 'error'; error: ImportRequestError };

const CREATED_AT = new Intl.DateTimeFormat('vi-VN', {
  dateStyle: 'short',
  timeStyle: 'short',
  timeZone: 'Asia/Ho_Chi_Minh',
});

type Loaded = HistoryView | { kind: 'denied'; status: 401 | 403; error?: ImportRequestError };

/** The pre-gate, then the list (D-B1b-1, D-B1b-3); never throws. */
async function loadHistory(token: string): Promise<Loaded> {
  const access = await loadImportAccess(token);
  if (access.answer === 'session') return { kind: 'denied', status: 401, error: access.error };
  if (access.answer === 'forbidden') return { kind: 'denied', status: 403, error: access.error };
  if (access.answer === 'unavailable') return { kind: 'error', error: access.error };
  try {
    return { kind: 'ready', items: await listBranchImports(token) };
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
}: {
  onOpen: (id: string) => void;
  refreshKey?: number;
}) {
  const { owner, outcome } = useUploadSnapshot();
  const [view, setView] = useState<HistoryView>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);

  // Reloads for a new session, after an upload answer (`outcome`), promotion (`refreshKey`) and on retry (`attempt`).
  // Only the latest load may update the view; a rerun or an unmount makes the previous one stale.
  useEffect(() => {
    if (!owner) return lockForOwner(null, { kind: 'session' });
    void [outcome, attempt, refreshKey]; // Reload triggers only.
    let live = true;
    void loadHistory(owner.token).then((loaded) => {
      if (!live) return;
      if (loaded.kind !== 'denied') return setView(loaded);
      const kind = loaded.status === 401 ? 'session' : 'forbidden';
      lockForOwner(owner, { kind, correlationId: loaded.error?.correlationId });
    });
    return () => {
      live = false;
    };
  }, [owner, outcome, attempt, refreshKey]);

  return (
    <section
      aria-labelledby="import-history-heading"
      data-testid="import-history"
      className="space-y-3 border-t border-[var(--border-subtle)] pt-4"
    >
      <h2 id="import-history-heading" className="text-base font-semibold">
        Lịch sử nhập chi nhánh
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
            setView({ kind: 'loading' });
            setAttempt((n) => n + 1);
          }}
        />
      )}
      {view.kind === 'ready' && view.items.length === 0 && (
        <div data-testid="import-history-empty" className="space-y-1 text-sm">
          <p className="font-medium">Chưa có lượt nhập chi nhánh nào.</p>
          <p className="text-[var(--text-secondary)]">
            Bước tiếp theo: tải tệp mẫu CSV ở trên, điền dữ liệu chi nhánh, rồi chọn tệp để tải lên
            kiểm tra.
          </p>
        </div>
      )}
      {view.kind === 'ready' && view.items.length > 0 && (
        <HistoryTable items={view.items} onOpen={onOpen} />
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
            {headers.map((h) => (
              <th key={h} scope="col" className="py-2 pr-3 font-medium">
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
                <td className="max-w-xs truncate py-2 pr-3 font-mono">{item.file_name}</td>
                <td className="py-2 pr-3 tabular-nums">{item.revision}</td>
                <td className="py-2 pr-3">
                  <span className={meta.badge}>{meta.label}</span>
                </td>
                {counts.map((value, i) => (
                  <td key={headers[i + 3]} className="py-2 pr-3 tabular-nums">
                    {value}
                  </td>
                ))}
                <td className="py-2 pr-3 tabular-nums">
                  {CREATED_AT.format(new Date(item.created_at))}
                </td>
                <td className="py-2 pr-3">
                  {/* D-B1c-1: opens this import's detail and row results. */}
                  <button
                    type="button"
                    data-testid="import-history-open"
                    className={`btn-secondary ${FOCUS_RING}`}
                    onClick={() => onOpen(item.id)}
                  >
                    Xem chi tiết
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
