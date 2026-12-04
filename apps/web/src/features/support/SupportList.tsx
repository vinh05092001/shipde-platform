'use client';

import Link from 'next/link';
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

/** `/support` (SCR-SUP-01): the signed-in shop's tickets, newest first. */
export function SupportList() {
  const { token, isHydrating, logout } = useAuth();
  const [filter, setFilter] = useState(START);
  const [attempt, setAttempt] = useState(0);
  const [load, setLoad] = useState<Load | null>(null);
  const signOut = useRef(logout);
  useEffect(() => {
    signOut.current = logout;
  }, [logout]);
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
  return (
    <div data-testid="support-list-page" className="flex flex-col gap-4">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-lg font-semibold text-[var(--text-primary)]">Yêu cầu hỗ trợ</h1>
        <Link className="btn-primary" href="/support/new">
          Tạo yêu cầu hỗ trợ
        </Link>
      </header>
      {!token ? (
        <SignedOutNotice action="xem yêu cầu hỗ trợ" />
      ) : (
        <>
          <div className="flex flex-wrap gap-3 text-sm">
            <label className="flex flex-col gap-1">
              Trạng thái
              <select
                className="input"
                value={filter.status}
                onChange={(e) => pick({ status: e.target.value as SupportListFilter['status'] })}
              >
                <option value="">Tất cả</option>
                {SUPPORT_STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {STATUS[s].label}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1">
              Gắn với
              <select
                className="input"
                value={filter.context_type}
                onChange={(e) =>
                  pick({ context_type: e.target.value as SupportListFilter['context_type'] })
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
          </div>
          {!current && (
            <p role="status" aria-busy="true" className="text-sm text-[var(--text-muted)]">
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
            <div data-testid="support-list-empty" className="max-w-3xl space-y-2 text-sm">
              <p className="font-semibold">Chưa có yêu cầu hỗ trợ nào</p>
              <p className="text-[var(--text-secondary)]">
                Tạo yêu cầu mới khi bạn cần trợ giúp kỹ thuật hoặc vận hành từ đội ngũ Ship Dễ
              </p>
            </div>
          )}
          {current?.rows && current.rows.length > 0 && (
            <ul data-testid="support-list" className="divide-y divide-[var(--border-subtle)]">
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
