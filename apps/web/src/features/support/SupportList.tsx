'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import React, { useEffect, useRef, useState } from 'react';
import { useAuth } from '@/context/AuthContext';
import {
  SUPPORT_CONTEXTS,
  SUPPORT_STATUSES,
  SupportRequestError,
  type SupportSummary,
} from './support-api';
import { CONTEXT, STATUS, when } from './support-labels';
import { fetchSupportList, LIST_PAGE, type SupportListFilter } from './support-thread-api';
import { SignedOutNotice } from './SignedOutNotice';
import { SupportProblem } from './SupportProblem';

type Load = { key: string } & (
  | { rows: SupportSummary[]; more: boolean; error?: undefined }
  | { error: SupportRequestError; rows?: undefined }
);

const START: SupportListFilter = { status: '', context_type: '', offset: 0 };

/** Reads the list filters from the address; an unknown value falls back to "Tất cả". */
export function readSupportListFilter(search: string): SupportListFilter {
  const params = new URLSearchParams(search);
  const status = params.get('status');
  const context = params.get('context_type');
  return {
    status: SUPPORT_STATUSES.find((s) => s === status) ?? '',
    context_type: SUPPORT_CONTEXTS.find((c) => c === context) ?? '',
    offset: 0,
  };
}

/** Writes the list filters into `search`, keeping every unrelated parameter. */
export function supportListFilterParams(filter: SupportListFilter, search = ''): URLSearchParams {
  const params = new URLSearchParams(search);
  for (const [name, value] of [
    ['status', filter.status],
    ['context_type', filter.context_type],
  ] as const) {
    if (value) params.set(name, value);
    else params.delete(name);
  }
  return params;
}

/** `/support` (SCR-SUP-01): the signed-in shop's tickets, newest first. */
export function SupportList() {
  const { token, isHydrating, logout } = useAuth();
  const searchParams = useSearchParams();
  const [filter, setFilter] = useState(() => readSupportListFilter(searchParams?.toString() ?? ''));
  const [attempt, setAttempt] = useState(0);
  const [load, setLoad] = useState<Load | null>(null);
  const signOut = useRef(logout);
  useEffect(() => {
    signOut.current = logout;
  }, [logout]);
  useEffect(() => {
    // Browser Back and Forward restore the filters recorded in the address.
    const restore = () => setFilter(readSupportListFilter(window.location.search));
    window.addEventListener('popstate', restore);
    return () => window.removeEventListener('popstate', restore);
  }, []);
  const key = `${token}|${filter.status}|${filter.context_type}|${filter.offset}|${attempt}`;

  useEffect(() => {
    if (!token) return;
    const requestId = `web-${attempt}-${Date.now().toString(36)}`;
    const controller = new AbortController();
    fetchSupportList(token, filter, controller.signal, requestId).then(
      (page) => {
        if (!controller.signal.aborted) setLoad({ key, ...page });
      },
      (caught: unknown) => {
        if (controller.signal.aborted) return;
        const error =
          caught instanceof SupportRequestError
            ? caught
            : new SupportRequestError('unavailable', requestId);
        setLoad({ key, error });
        if (error.kind === 'unauthenticated') signOut.current();
      }
    );
    return () => controller.abort();
  }, [key, token, filter, attempt]);

  if (isHydrating) return null;
  const current = load?.key === key ? load : null;
  const pick = (change: Partial<SupportListFilter>) =>
    setFilter((f) => ({ ...f, ...change, offset: change.offset ?? 0 }));
  /** A filter change starts again at the first page and becomes one history entry. */
  const applyFilter = (next: SupportListFilter) => {
    setFilter({ ...next, offset: 0 });
    const url = new URL(window.location.href);
    url.search = supportListFilterParams(next, url.search).toString();
    if (url.href !== window.location.href) window.history.pushState(null, '', url);
  };
  const filtered = filter.status !== '' || filter.context_type !== '';
  return (
    <div data-testid="support-list-page" className="mx-auto max-w-7xl flex flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-(--text-primary)">Yêu cầu hỗ trợ</h1>
          <p className="text-sm text-(--text-secondary)">
            Theo dõi và trao đổi trực tiếp với đội ngũ hỗ trợ kỹ thuật, vận hành Ship Dễ.
          </p>
        </div>
        <Link className="btn-primary" href="/support/new">
          Tạo yêu cầu hỗ trợ
        </Link>
      </div>
      {!token ? (
        <SignedOutNotice action="xem yêu cầu hỗ trợ" />
      ) : (
        <>
          <div className="modern-card p-4 flex flex-wrap gap-4 text-sm">
            <label className="flex flex-col gap-1.5 min-w-44 font-medium text-(--text-secondary)">
              Trạng thái
              <select
                className="modern-input"
                value={filter.status}
                onChange={(e) =>
                  applyFilter({ ...filter, status: e.target.value as SupportListFilter['status'] })
                }
              >
                <option value="">Tất cả</option>
                {SUPPORT_STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {STATUS[s].label}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1.5 min-w-44 font-medium text-(--text-secondary)">
              Gắn với
              <select
                className="modern-input"
                value={filter.context_type}
                onChange={(e) =>
                  applyFilter({
                    ...filter,
                    context_type: e.target.value as SupportListFilter['context_type'],
                  })
                }
              >
                <option value="">Tất cả</option>
                {SUPPORT_CONTEXTS.map((c) => (
                  <option key={c} value={c}>
                    {CONTEXT[c]}
                  </option>
                ))}
              </select>
            </label>
            {filtered && (
              <button
                type="button"
                className="btn-secondary self-end"
                onClick={() => applyFilter(START)}
              >
                Xóa bộ lọc
              </button>
            )}
          </div>
          {!current && (
            <p role="status" aria-busy="true" className="text-sm text-(--text-muted)">
              Đang tải danh sách yêu cầu hỗ trợ…
            </p>
          )}
          {current?.error && (
            <SupportProblem
              error={current.error}
              action="read"
              onRetry={() => setAttempt((n) => n + 1)}
            />
          )}
          {current?.rows?.length === 0 && filter.offset === 0 && (
            <div
              data-testid="support-list-empty"
              className="modern-card p-8 text-center space-y-2 text-sm"
            >
              <p className="font-semibold text-(--text-primary)">Chưa có yêu cầu hỗ trợ nào</p>
              <p className="text-(--text-secondary)">
                Tạo yêu cầu mới khi bạn cần trợ giúp kỹ thuật hoặc vận hành từ đội ngũ Ship Dễ.
              </p>
            </div>
          )}
          {current?.rows && current.rows.length > 0 && (
            <ul
              data-testid="support-list"
              className="modern-card divide-y divide-(--border-subtle) px-4"
            >
              {current.rows.map((row) => (
                <li key={row.id} className="flex flex-wrap items-center gap-3 py-2 text-sm">
                  <Link className="font-medium underline break-words" href={`/support/${row.id}`}>
                    {row.subject}
                  </Link>
                  <span className={STATUS[row.status].badge}>{STATUS[row.status].label}</span>
                  <span className="text-[var(--text-muted)]">{CONTEXT[row.context_type]}</span>
                  <span className="tabular-nums text-[var(--text-muted)]">
                    {when(row.created_at)}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {current?.rows && (filter.offset > 0 || current.more) && (
            <nav aria-label="Phân trang yêu cầu hỗ trợ" className="flex gap-2">
              <button
                type="button"
                className="btn-secondary"
                disabled={filter.offset === 0}
                onClick={() => pick({ offset: Math.max(0, filter.offset - LIST_PAGE) })}
              >
                Trang trước
              </button>
              <button
                type="button"
                className="btn-secondary"
                disabled={!current.more}
                onClick={() => pick({ offset: filter.offset + LIST_PAGE })}
              >
                Trang sau
              </button>
            </nav>
          )}
        </>
      )}
    </div>
  );
}
