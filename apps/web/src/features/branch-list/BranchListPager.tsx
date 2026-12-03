'use client';

import React from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import {
  PAGE_SIZES,
  SORT_OPTIONS,
  pageCount,
  type BranchListQuery,
  type BranchSort,
} from './branch-list-query';

const SELECT =
  'min-h-10 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-card)] px-2 text-sm text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--primary)] disabled:opacity-50';
const STEP =
  'inline-flex min-h-10 items-center gap-1 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-card)] px-3 text-sm text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] focus:outline-none focus:ring-2 focus:ring-[var(--primary)] disabled:cursor-not-allowed disabled:opacity-50';

/** Sort, page size and page steps for the server-paged branch list. */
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
      className="flex flex-col gap-3 border-t border-[var(--border-subtle)] pt-3 sm:flex-row sm:items-center sm:justify-between"
    >
      <div className="flex flex-wrap items-center gap-3 text-sm text-[var(--text-secondary)]">
        <label className="flex items-center gap-2">
          <span>Sắp xếp</span>
          <select
            data-testid="branch-sort"
            value={query.sort}
            disabled={busy}
            onChange={(event) => onChange({ sort: event.target.value as BranchSort })}
            className={SELECT}
          >
            {SORT_OPTIONS.map((option) => (
              <option key={option.value || 'default'} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-2">
          <span>Số dòng mỗi trang</span>
          <select
            data-testid="branch-page-size"
            value={query.limit}
            disabled={busy}
            onChange={(event) => onChange({ limit: Number(event.target.value) })}
            className={SELECT}
          >
            {PAGE_SIZES.map((size) => (
              <option key={size} value={size}>
                {size}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="flex items-center gap-2">
        <p
          data-testid="branch-page-status"
          aria-live="polite"
          className="text-sm tabular-nums text-[var(--text-secondary)]"
        >
          {pages === null ? 'Đang tải…' : `Trang ${query.page}/${pages} · ${total} chi nhánh`}
        </p>
        <button
          type="button"
          data-testid="branch-page-prev"
          disabled={busy || query.page <= 1}
          onClick={() => onChange({ page: query.page - 1 })}
          className={STEP}
        >
          <ChevronLeft aria-hidden className="h-4 w-4" />
          Trang trước
        </button>
        <button
          type="button"
          data-testid="branch-page-next"
          disabled={busy || pages === null || query.page >= pages}
          onClick={() => onChange({ page: query.page + 1 })}
          className={STEP}
        >
          Trang sau
          <ChevronRight aria-hidden className="h-4 w-4" />
        </button>
      </div>
    </nav>
  );
}
