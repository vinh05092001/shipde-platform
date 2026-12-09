'use client';

import React from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import {
  DEFAULT_QUERY,
  MAX_PAGE,
  PAGE_SIZES,
  SORT_OPTIONS,
  hasListFilters,
  pageCount,
  type WarehouseListQuery,
  type WarehouseSort,
} from './list-query';

const SELECT =
  'min-h-10 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-card)] px-2 text-sm text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--primary)] disabled:opacity-50';
const STEP =
  'inline-flex min-h-10 items-center gap-1 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-card)] px-3 text-sm text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] focus:outline-none focus:ring-2 focus:ring-[var(--primary)] disabled:cursor-not-allowed disabled:opacity-50';

/** Sort, page size and page steps for the server-paged warehouse list. */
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
  const sizes: readonly number[] = PAGE_SIZES.some((size) => size === query.limit)
    ? PAGE_SIZES
    : [...PAGE_SIZES, query.limit].sort((a, b) => a - b);
  return (
    <nav
      aria-label="Phân trang danh sách kho hàng"
      data-testid="warehouse-pager"
      className="flex flex-col gap-3 border-t border-[var(--border-subtle)] pt-3 sm:flex-row sm:items-center sm:justify-between"
    >
      <div className="flex flex-wrap items-center gap-3 text-sm text-[var(--text-secondary)]">
        <label className="flex items-center gap-2">
          <span>Sắp xếp</span>
          <select
            data-testid="warehouse-sort"
            value={query.sort}
            disabled={busy}
            onChange={(event) => onChange({ sort: event.target.value as WarehouseSort })}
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
            data-testid="warehouse-page-size"
            value={query.limit}
            disabled={busy}
            onChange={(event) => onChange({ limit: Number(event.target.value) })}
            className={SELECT}
          >
            {sizes.map((size) => (
              <option key={size} value={size}>
                {size}
              </option>
            ))}
          </select>
        </label>
        {hasListFilters(query) && (
          <button
            type="button"
            data-testid="warehouse-clear-filters"
            disabled={busy}
            onClick={() => onChange({ ...DEFAULT_QUERY })}
            className={STEP}
          >
            Xóa bộ lọc
          </button>
        )}
      </div>
      <div className="flex items-center gap-2">
        <p
          data-testid="warehouse-page-status"
          aria-live="polite"
          className="text-sm tabular-nums text-[var(--text-secondary)]"
        >
          {pages === null ? 'Đang tải…' : `Trang ${query.page}/${pages} · ${total} kho`}
        </p>
        {total !== null && total > MAX_PAGE * query.limit && (
          <p data-testid="warehouse-page-cap" className="text-xs text-[var(--text-muted)]">
            Chỉ xem được {MAX_PAGE} trang đầu. Lọc hoặc sắp xếp lại để thu hẹp danh sách.
          </p>
        )}
        <button
          type="button"
          data-testid="warehouse-page-prev"
          disabled={busy || query.page <= 1}
          onClick={() => onChange({ page: query.page - 1 })}
          className={STEP}
        >
          <ChevronLeft aria-hidden className="h-4 w-4" />
          Trang trước
        </button>
        <button
          type="button"
          data-testid="warehouse-page-next"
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
