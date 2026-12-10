'use client';

import React from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { MAX_PAGE, pageCount, type WarehouseListQuery } from './list-query';

/** Page steps for the server-paged warehouse list. */
export function WarehouseListPager({
  query,
  total,
  busy,
  onChange,
}: {
  query: WarehouseListQuery;
  /** Total from the last answered page; null while nothing has been answered. */
  total: number | null;
  busy: boolean;
  onChange: (next: Partial<WarehouseListQuery>) => void;
}) {
  const pages = total === null ? null : pageCount(total, query.limit);
  return (
    <nav
      aria-label="Phân trang danh sách kho hàng"
      data-testid="warehouse-pager"
      className="border-t border-(--border-subtle) px-4 py-3"
    >
      <div className="flex flex-wrap items-center gap-2">
        <p
          data-testid="warehouse-page-status"
          aria-live="polite"
          className="mr-auto text-sm tabular-nums text-(--text-secondary)"
        >
          {pages === null ? 'Đang tải…' : `Trang ${query.page}/${pages} · ${total} kho`}
        </p>
        {total !== null && total > MAX_PAGE * query.limit && (
          <p data-testid="warehouse-page-cap" className="text-xs text-(--text-muted)">
            Chỉ xem được {MAX_PAGE} trang đầu. Lọc hoặc sắp xếp lại để thu hẹp danh sách.
          </p>
        )}
        <button
          type="button"
          data-testid="warehouse-page-prev"
          disabled={busy || query.page <= 1}
          onClick={() => onChange({ page: query.page - 1 })}
          className="btn-secondary"
        >
          <ChevronLeft aria-hidden className="h-4 w-4" />
          Trang trước
        </button>
        <button
          type="button"
          data-testid="warehouse-page-next"
          disabled={busy || pages === null || query.page >= pages}
          onClick={() => onChange({ page: query.page + 1 })}
          className="btn-secondary"
        >
          Trang sau
          <ChevronRight aria-hidden className="h-4 w-4" />
        </button>
      </div>
    </nav>
  );
}
