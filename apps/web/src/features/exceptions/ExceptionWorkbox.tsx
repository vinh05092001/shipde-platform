'use client';

import React, { useState, useSyncExternalStore } from 'react';
import { AlertTriangle, Inbox, SearchX } from 'lucide-react';
import type { ExceptionWorkItem } from '@shipde/contracts';
import {
  CorrelationId,
  ErrorPanel,
  ForbiddenPanel,
  LoadingPanel,
} from '@/components/notifications/StatePanels';
import { EmptyState } from '@/components/ui/EmptyState';
import { PAGE_SIZE, WorkboxError, type WorkboxFilters } from './exceptions-api';
import { FilterControls } from './FilterControls';
import { MAX_WORKBOX_PAGE, clearFilters, isFiltered } from './filter-query';
import { STATUS_GROUPS, type StatusGroup } from './labels';
import type { Lookup } from './session-end';
import { StatusTabs, activeGroup, withGroup } from './StatusTabs';
import { SummaryCards } from './SummaryCards';
import { useExceptionWorkbox } from './useExceptionWorkbox';
import { Card, HEADS, NO_PEOPLE, type People, Row } from './WorkboxRow';

const FORBIDDEN_LINKS = [{ href: '/', label: 'Về bảng điều khiển' }];

/** Below md (768px) cases are cards; the server render and wider screens get the table. */
const NARROW = '(max-width: 767px)';
function useNarrow() {
  return useSyncExternalStore(
    (onChange) => {
      const media = window.matchMedia(NARROW);
      media.addEventListener('change', onChange);
      return () => media.removeEventListener('change', onChange);
    },
    () => window.matchMedia(NARROW).matches,
    () => false
  );
}

export function ExceptionWorkboxTable({
  items,
  evaluatedAt,
  page,
  people = NO_PEOPLE,
}: {
  items: ExceptionWorkItem[];
  evaluatedAt: string;
  page: number;
  people?: People;
}) {
  const narrow = useNarrow();
  if (narrow)
    return (
      <ul
        aria-label={`Ngoại lệ giao hàng, hạn gần nhất trước, trang ${page}`}
        data-testid="exception-cards"
        className="space-y-3"
      >
        {items.map((item) => (
          <Card key={item.id} item={item} evaluatedAt={evaluatedAt} people={people} />
        ))}
      </ul>
    );
  // Keyboard-focusable named scroll region (axe scrollable-region-focusable): a narrow desktop
  // window scrolls the table sideways inside this region, not the document.
  return (
    <div
      role="region"
      aria-label="Bảng hộp việc ngoại lệ giao hàng"
      tabIndex={0}
      data-testid="exception-table-scroll"
      className="overflow-x-auto rounded-xl border border-(--border-subtle) bg-(--bg-card) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--border-focus)"
    >
      <table className="modern-table" data-testid="exception-table">
        <caption className="sr-only">Ngoại lệ giao hàng, hạn gần nhất trước, trang {page}</caption>
        <thead>
          <tr>
            {HEADS.map((head) => (
              <th
                key={head.label}
                scope="col"
                className={`px-3! whitespace-nowrap${head.align === 'right' ? ' text-right' : ''}`}
              >
                {head.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {items.map((item) => (
            <Row key={item.id} item={item} evaluatedAt={evaluatedAt} people={people} />
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** What an empty page means for the tab and filters in force, in plain words (B4). */
function emptyCopy(group: StatusGroup | null, filtered: boolean, page: number) {
  if (page > 1)
    return {
      title: 'Trang này không còn ngoại lệ nào',
      description: 'Các ca trên trang này đã được xử lý hoặc chuyển trạng thái.',
    };
  if (filtered)
    return {
      title: 'Không có ngoại lệ nào khớp bộ lọc',
      description: 'Thử bỏ bớt bộ lọc hoặc kiểm tra lại mã vận đơn.',
    };
  const copy: Record<StatusGroup, { title: string; description: string }> = {
    NEEDS_ACTION: {
      title: 'Không có ngoại lệ nào đang mở',
      description: 'Hiện chưa cần xử lý gì. Đơn gặp sự cố mới sẽ hiện ở đây.',
    },
    WAITING_REATTEMPT: {
      title: 'Không có đơn nào chờ giao lại',
      description: 'Đơn đã yêu cầu hãng giao lại sẽ hiện ở đây cho tới khi có kết quả.',
    },
    RESCUED: {
      title: 'Chưa có đơn nào được cứu',
      description: 'Đơn giao thành công sau khi xử lý sự cố sẽ hiện ở đây.',
    },
    RETURNS: {
      title: 'Không có đơn nào đang hoặc đã hoàn',
      description: 'Đơn được chuyển hoàn về shop sẽ hiện ở đây.',
    },
    ALL: {
      title: 'Chưa có ngoại lệ giao hàng nào',
      description: 'Khi đơn gặp sự cố giao hàng, ca xử lý sẽ hiện ở đây.',
    },
  };
  return copy[group ?? 'ALL'];
}

/** SCR-EXC-01 exception workbox (FEAT-EXC-02 Slice B, redesigned in B4). Read-only. */
export function ExceptionWorkbox({
  token,
  onSessionInvalid,
}: {
  token: string;
  onSessionInvalid: (token: string, report: Lookup) => void;
}) {
  const {
    access,
    accessError,
    locked,
    filters,
    setFilters,
    page,
    setPage,
    retry,
    loading,
    data,
    error,
    userId,
    historyRevision,
    summary,
    warehouses,
    assignees,
  } = useExceptionWorkbox(token, onSessionInvalid);
  const [cleared, setCleared] = useState({ count: 0, atRevision: -1 });

  if (locked || access === 'forbidden') {
    // A missing permission on two good answers is not an error and has no lookup code.
    const shown = locked ?? accessError ?? new WorkboxError('forbidden', '');
    return (
      <ForbiddenPanel
        message={shown.message}
        correlationId={shown.correlationId || null}
        links={FORBIDDEN_LINKS}
      />
    );
  }
  // The page swaps to the sign-in panel once the session is dropped.
  if (access === 'session' || error?.kind === 'session') return null;

  if (access === 'unavailable') {
    return (
      <ErrorPanel
        title="Không kiểm tra được quyền truy cập"
        // loadAccess gives every unavailable answer the failed request's lookup code (round 6).
        error={accessError ?? new WorkboxError('unavailable', '')}
        onRetry={retry}
      />
    );
  }

  // D27: names from this page first, then the picker list; the signed-in user is "Tôi".
  const people: People = {
    userId,
    name: (id) =>
      data?.assigneeNames[id] ?? assignees?.find((person) => person.id === id)?.name ?? null,
  };
  const filtered = isFiltered(filters);
  const items = data?.items ?? [];
  const group = activeGroup(filters);
  const change = (next: WorkboxFilters) => {
    // "Xóa lọc" and the empty state's clear restart the inputs and focus the search box.
    if (!isFiltered(next) && filtered)
      setCleared(({ count }) => ({ count: count + 1, atRevision: historyRevision }));
    setFilters(next);
  };
  const clearAll = () => change(clearFilters(filters));
  const empty = emptyCopy(group, filtered, page);
  // Hidden when there is one page or none: page 1 that is not full has no next page.
  const paged = !loading && !error && (page > 1 || items.length >= PAGE_SIZE);

  return (
    <div className="space-y-4">
      <SummaryCards summary={summary} filters={filters} onChange={change} />
      {/* Tabs, then the filter bar and its chips, then the list (design direction section 2). */}
      <StatusTabs filters={filters} summary={summary} onChange={change} />
      <FilterControls
        key={`${historyRevision}:${cleared.count}`}
        focusAfterClear={cleared.atRevision === historyRevision}
        filters={filters}
        userId={userId}
        warehouses={warehouses}
        assignees={assignees}
        ownerName={people.name}
        onChange={change}
      />

      <div
        id="exception-results"
        role="tabpanel"
        aria-labelledby={group ? `exception-tab-${group}` : undefined}
        aria-label={group ? undefined : 'Kết quả lọc'}
        className="space-y-4"
      >
        {loading ? (
          <LoadingPanel label="Đang tải hộp việc ngoại lệ" />
        ) : error?.kind === 'validation' ? (
          <section
            role="alert"
            data-testid="state-validation"
            className="modern-card space-y-3 p-6"
          >
            <h2 className="flex items-center gap-2 font-semibold">
              <AlertTriangle aria-hidden="true" className="h-5 w-5 text-(--status-warn-text)" />
              Không áp dụng được bộ lọc
            </h2>
            <p className="text-sm text-(--text-secondary)">{error.message}</p>
            <CorrelationId value={error.correlationId} />
            <button type="button" className="btn-secondary" onClick={clearAll}>
              Xoá bộ lọc và tải lại
            </button>
          </section>
        ) : error ? (
          <ErrorPanel title="Không tải được hộp việc ngoại lệ" error={error} onRetry={retry} />
        ) : items.length === 0 || !data ? (
          <EmptyState
            icon={filtered ? SearchX : Inbox}
            title={empty.title}
            description={empty.description}
            testId="state-empty"
          >
            {page > 1 && (
              <button type="button" className="btn-secondary" onClick={() => setPage(page - 1)}>
                Về trang trước
              </button>
            )}
            {page === 1 && filtered && (
              <button type="button" className="btn-secondary" onClick={clearAll}>
                Xóa lọc
              </button>
            )}
            {page === 1 && !filtered && group !== 'NEEDS_ACTION' && (
              <button
                type="button"
                className="btn-secondary"
                onClick={() => change(withGroup(filters, 'NEEDS_ACTION'))}
              >
                Xem {STATUS_GROUPS.NEEDS_ACTION.label.toLowerCase()}
              </button>
            )}
            {page === 1 && !filtered && (
              <button type="button" className="btn-secondary" onClick={retry}>
                Tải lại hộp việc
              </button>
            )}
          </EmptyState>
        ) : (
          <ExceptionWorkboxTable
            items={items}
            evaluatedAt={data.evaluatedAt}
            page={page}
            people={people}
          />
        )}

        {paged && (
          <nav aria-label="Phân trang" className="flex items-center justify-end gap-3 text-sm">
            <button
              type="button"
              className="btn-secondary"
              disabled={page <= 1}
              onClick={() => setPage(page - 1)}
            >
              Trang trước
            </button>
            <span className="tabular-nums" aria-live="polite">
              Trang {page}
            </span>
            <button
              type="button"
              className="btn-secondary"
              disabled={page >= MAX_WORKBOX_PAGE || items.length < PAGE_SIZE}
              onClick={() => setPage(page + 1)}
            >
              Trang sau
            </button>
          </nav>
        )}
      </div>
    </div>
  );
}
