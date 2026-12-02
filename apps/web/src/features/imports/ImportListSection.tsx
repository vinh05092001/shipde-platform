'use client';

import React from 'react';
import type { ImportSummary } from '@shipde/contracts';
import {
  IMPORT_LIST_LIMIT,
  formatImportTime,
  getImportStatusDisplay,
  mapRequestErrorMessage,
  type ImportRequestError,
} from './import-state';
import { ErrorNotice, FOCUS_RING, StatusBadge } from './ImportFeedback';

export interface ImportListSectionProps {
  items: readonly ImportSummary[];
  total: number;
  offset: number;
  loading: boolean;
  error: ImportRequestError | null;
  selectedId: string | null;
  onRetry: () => void;
  onSelect: (id: string) => void;
  onPrevPage: () => void;
  onNextPage: () => void;
  onFocusUpload: () => void;
}

export function ImportListSection({
  items,
  total,
  offset,
  loading,
  error,
  selectedId,
  onRetry,
  onSelect,
  onPrevPage,
  onNextPage,
  onFocusUpload,
}: ImportListSectionProps) {
  const currentPage = Math.floor(offset / IMPORT_LIST_LIMIT) + 1;
  const totalPages = Math.max(1, Math.ceil(total / IMPORT_LIST_LIMIT));

  return (
    <section aria-labelledby="imports-list-heading" className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2
          id="imports-list-heading"
          className="text-base font-semibold text-[var(--text-primary)]"
        >
          Lịch sử lượt nhập chi nhánh
        </h2>
        {total > 0 && (
          <span className="text-xs tabular-nums text-[var(--text-muted)]">
            Tổng {total} lượt nhập
          </span>
        )}
      </div>

      {loading && (
        <div aria-busy="true" data-testid="imports-list-loading" className="space-y-2 py-2">
          <div className="h-10 w-full animate-pulse rounded bg-[var(--bg-subtle)]" />
          <div className="h-10 w-full animate-pulse rounded bg-[var(--bg-subtle)]" />
          <div className="h-10 w-full animate-pulse rounded bg-[var(--bg-subtle)]" />
        </div>
      )}

      {!loading && error && (
        <ErrorNotice
          testId="imports-list-error"
          message={mapRequestErrorMessage(error, 'list')}
          correlationId={error.correlationId}
          onRetry={onRetry}
        />
      )}

      {!loading && !error && items.length === 0 && (
        <div
          data-testid="imports-list-empty"
          className="space-y-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-6 text-center"
        >
          <p className="text-sm font-medium text-[var(--text-primary)]">
            Chưa có lượt nhập chi nhánh nào.
          </p>
          <p className="text-sm text-[var(--text-secondary)]">
            Bước tiếp theo: Tải tệp mẫu CSV chi nhánh ở phía trên, điền dữ liệu rồi chọn tệp để tải
            lên kiểm tra.
          </p>
          <div>
            <button type="button" className={`btn-secondary ${FOCUS_RING}`} onClick={onFocusUpload}>
              Chọn tệp CSV ngay
            </button>
          </div>
        </div>
      )}

      {!loading && !error && items.length > 0 && (
        <>
          <div className="overflow-x-auto">
            <table className="modern-table">
              <thead>
                <tr>
                  <th scope="col">Tên tệp</th>
                  <th scope="col">Phiên bản</th>
                  <th scope="col">Trạng thái</th>
                  <th scope="col">Tổng / Hợp lệ / Lỗi / Cảnh báo</th>
                  <th scope="col">Thời gian tạo</th>
                  <th scope="col">Chi tiết</th>
                </tr>
              </thead>
              <tbody>
                {items.map((item) => {
                  const isSelected = selectedId === item.id;
                  return (
                    <tr key={item.id}>
                      <td className="font-medium">{item.file_name}</td>
                      <td className="font-mono text-xs tabular-nums">#{item.revision}</td>
                      <td>
                        <StatusBadge display={getImportStatusDisplay(item.status)} />
                      </td>
                      <td className="tabular-nums text-xs text-[var(--text-secondary)]">
                        {item.total_rows} / {item.valid_rows} / {item.error_rows} /{' '}
                        {item.warning_rows}
                      </td>
                      <td className="tabular-nums text-xs text-[var(--text-secondary)]">
                        {formatImportTime(item.created_at)}
                      </td>
                      <td>
                        <button
                          type="button"
                          data-testid={`open-import-${item.id}`}
                          aria-pressed={isSelected}
                          className={`btn-secondary ${FOCUS_RING}`}
                          onClick={() => onSelect(item.id)}
                        >
                          {isSelected ? 'Đang xem' : 'Xem chi tiết'}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {total > IMPORT_LIST_LIMIT && (
            <div className="flex flex-wrap items-center justify-between gap-3 pt-2 text-sm text-[var(--text-secondary)]">
              <span className="tabular-nums">
                Trang {currentPage} / {totalPages}
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  data-testid="imports-list-prev"
                  className={`btn-secondary ${FOCUS_RING}`}
                  disabled={offset === 0}
                  onClick={onPrevPage}
                >
                  Trang trước
                </button>
                <button
                  type="button"
                  data-testid="imports-list-next"
                  className={`btn-secondary ${FOCUS_RING}`}
                  disabled={offset + IMPORT_LIST_LIMIT >= total}
                  onClick={onNextPage}
                >
                  Trang sau
                </button>
              </div>
            </div>
          )}
        </>
      )}
    </section>
  );
}
