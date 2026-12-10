'use client';

import React from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { pageCount, type BranchListQuery } from './branch-list-query';

/** Page steps for the server-paged branch list. */
export function BranchListPager({
  query,
  total,
  busy,
  onChange,
}: {
  query: BranchListQuery;
  /** Total from the last answered page; null while nothing has been answered. */
  total: number | null;
  busy: boolean;
  onChange: (next: Partial<BranchListQuery>) => void;
}) {
  const pages = total === null ? null : pageCount(total, query.limit);
  return (
    <nav
      aria-label="Phân trang danh sách chi nhánh"
      data-testid="branch-pager"
      className="border-t border-(--border-subtle) px-4 py-3"
    >
      <div className="flex flex-wrap items-center gap-2">
        <p
          data-testid="branch-page-status"
          aria-live="polite"
          className="mr-auto text-sm tabular-nums text-(--text-secondary)"
        >
          {pages === null ? 'Đang tải…' : `Trang ${query.page}/${pages} · ${total} chi nhánh`}
        </p>
        <button
          type="button"
          data-testid="branch-page-prev"
          disabled={busy || query.page <= 1}
          onClick={() => onChange({ page: query.page - 1 })}
          className="btn-secondary"
        >
          <ChevronLeft aria-hidden className="h-4 w-4" />
          Trang trước
        </button>
        <button
          type="button"
          data-testid="branch-page-next"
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
