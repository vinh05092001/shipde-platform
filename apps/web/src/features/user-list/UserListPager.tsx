'use client';

import React from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import {
  MAX_PAGE,
  PAGE_SIZES,
  SORT_OPTIONS,
  pageCount,
  type UserListQuery,
  type UserSort,
} from './user-list-query';

const SELECT =
  'min-h-10 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-card)] px-2.5 text-sm text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--primary)] disabled:opacity-50';
const STEP =
  'inline-flex min-h-10 items-center gap-1 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-card)] px-3 text-sm text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] focus:outline-none focus:ring-2 focus:ring-[var(--primary)] disabled:cursor-not-allowed disabled:border-[var(--border-subtle)] disabled:bg-[var(--bg-hover)] disabled:text-[var(--text-muted)]';

/** Sort, page size and page steps for the server-paged users list (FEAT-COM-02 B4). */
export function UserListPager({
  query,
  total,
  busy,
  onChange,
}: {
  query: UserListQuery;
  /** Total from the last answered page; null while nothing has been answered. */
  total: number | null;
  busy: boolean;
  onChange: (next: Partial<UserListQuery>) => void;
}) {
  const pages = total === null ? null : pageCount(total, query.limit);
  return (
    <nav
      aria-label="Phân trang danh sách người dùng"
      data-testid="users-pager"
      className="flex flex-col gap-3 border-t border-[var(--border-subtle)] pt-3 lg:flex-row lg:items-center lg:justify-between"
    >
      <div className="flex flex-wrap items-center gap-3 text-sm text-[var(--text-secondary)]">
        <label className="flex flex-wrap items-center gap-2">
          <span>Sắp xếp</span>
          <select
            data-testid="users-sort"
            value={query.sort}
            disabled={busy}
            onChange={(event) => onChange({ sort: event.target.value as UserSort })}
            className={SELECT}
          >
            {SORT_OPTIONS.map((option) => (
              <option key={option.value || 'default'} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-wrap items-center gap-2">
          <span>Số dòng mỗi trang</span>
          <select
            data-testid="users-page-size"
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
      <div className="flex flex-wrap items-center gap-2">
        <p
          data-testid="users-page-status"
          aria-live="polite"
          className="text-sm tabular-nums text-[var(--text-secondary)]"
        >
          {pages === null ? 'Đang tải…' : `Trang ${query.page}/${pages} · ${total} nhân sự`}
        </p>
        {total !== null && total > MAX_PAGE * query.limit && (
          <p data-testid="users-page-cap" className="text-xs text-[var(--text-muted)]">
            Chỉ xem được {MAX_PAGE} trang đầu. Lọc hoặc sắp xếp lại để thu hẹp danh sách.
          </p>
        )}
        <button
          type="button"
          data-testid="users-page-prev"
          disabled={busy || query.page <= 1}
          onClick={() => onChange({ page: query.page - 1 })}
          className={STEP}
        >
          <ChevronLeft aria-hidden="true" className="h-4 w-4" />
          Trang trước
        </button>
        <button
          type="button"
          data-testid="users-page-next"
          disabled={busy || pages === null || query.page >= pages}
          onClick={() => onChange({ page: query.page + 1 })}
          className={STEP}
        >
          Trang sau
          <ChevronRight aria-hidden="true" className="h-4 w-4" />
        </button>
      </div>
    </nav>
  );
}
