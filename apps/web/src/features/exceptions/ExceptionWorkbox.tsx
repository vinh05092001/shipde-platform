'use client';

import React, { useState, useSyncExternalStore } from 'react';
import Link from 'next/link';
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
import { clearFilters } from './filter-chips';
import { FilterControls } from './FilterControls';
import { MAX_WORKBOX_PAGE, isFiltered } from './filter-query';
import {
  CARRIER_LABEL,
  DUE_BADGE,
  SHIPMENT_STATUS_LABEL,
  STATUS_GROUPS,
  STATUS_LABEL,
  type StatusGroup,
  TYPE_LABEL,
  formatAge,
  formatCod,
  formatDateTime,
  formatDueIn,
} from './labels';
import type { Lookup } from './session-end';
import { StatusTabs, activeGroup, withGroup } from './StatusTabs';
import { SummaryCards } from './SummaryCards';
import { useExceptionWorkbox } from './useExceptionWorkbox';

const FORBIDDEN_LINKS = [{ href: '/', label: 'Về bảng điều khiển' }];

/** Urgency stripe on the row's first cell, from the status tokens (colour always with a label). */
const STRIPE: Record<ExceptionWorkItem['due_state'], string> = {
  OVERDUE: 'border-l-4 border-l-(--status-risk-border)',
  DUE_SOON: 'border-l-4 border-l-(--status-warn-border)',
  ON_TRACK: 'border-l-4 border-l-(--status-ok-border)',
};

const code = (item: ExceptionWorkItem) =>
  // The contract allows an empty code; a dash keeps the cell readable.
  item.tracking_code.trim() === '' ? '—' : item.tracking_code;

function Owner({ item }: { item: ExceptionWorkItem }) {
  return item.assigned_to ? (
    <span className="font-mono text-xs break-all">{item.assigned_to}</span>
  ) : (
    <span className="text-(--text-secondary)">Chưa có người xử lý</span>
  );
}

/** The case's next steps: the existing assignment and redelivery screens and the tracking page. */
function Actions({ item }: { item: ExceptionWorkItem }) {
  const id = encodeURIComponent(item.id);
  const link =
    'inline-flex items-center rounded-md border border-(--border-subtle) px-2 py-1 text-xs font-semibold whitespace-nowrap text-(--primary) hover:border-(--primary) focus-visible:outline-2 focus-visible:outline-(--border-focus)';
  const waybill = code(item);
  return (
    <div className="flex flex-wrap gap-1">
      <Link
        className={link}
        href={`/exceptions/${id}/assignment`}
        aria-label={`Phân công ${waybill}`}
      >
        Phân công
      </Link>
      <Link
        className={link}
        href={`/exceptions/${id}/redelivery`}
        aria-label={`Giao lại ${waybill}`}
      >
        Giao lại
      </Link>
      <Link
        className={link}
        href={`/shipments/${encodeURIComponent(item.shipment_id)}/tracking`}
        aria-label={`Hành trình ${waybill}`}
      >
        Hành trình
      </Link>
    </div>
  );
}

function Due({ item, evaluatedAt }: { item: ExceptionWorkItem; evaluatedAt: string }) {
  const due = DUE_BADGE[item.due_state];
  return (
    <>
      <span className={`${due.className} whitespace-nowrap`}>{due.label}</span>
      <span className="block text-xs font-semibold whitespace-nowrap tabular-nums">
        {formatDueIn(item.deadline_at, evaluatedAt)}
      </span>
      <span className="block text-xs whitespace-nowrap text-(--text-secondary) tabular-nums">
        Hạn {formatDateTime(item.deadline_at)}
      </span>
    </>
  );
}

function Row({ item, evaluatedAt }: { item: ExceptionWorkItem; evaluatedAt: string }) {
  return (
    <tr data-testid={`exception-row-${item.id}`}>
      <td className={STRIPE[item.due_state]}>
        <Due item={item} evaluatedAt={evaluatedAt} />
      </td>
      <td>
        <span className="font-mono whitespace-nowrap">{code(item)}</span>
        <span className="block text-xs text-(--text-secondary)">
          {CARRIER_LABEL[item.carrier_code]}
        </span>
      </td>
      <td>{TYPE_LABEL[item.exception_type]}</td>
      <td>
        {STATUS_LABEL[item.status]}
        <span className="block text-xs text-(--text-secondary)">
          Vận đơn: {SHIPMENT_STATUS_LABEL[item.shipment_status]}
        </span>
      </td>
      <td className="whitespace-nowrap tabular-nums">{formatAge(item.created_at, evaluatedAt)}</td>
      <td className="text-right font-semibold whitespace-nowrap tabular-nums">
        {formatCod(item.cod_amount)}
      </td>
      <td className="text-right tabular-nums">{item.failed_attempts}</td>
      <td>
        <Owner item={item} />
      </td>
      <td>
        <Actions item={item} />
      </td>
    </tr>
  );
}

/** One case as a card for narrow screens (below md): the same facts, stacked. */
function Card({ item, evaluatedAt }: { item: ExceptionWorkItem; evaluatedAt: string }) {
  return (
    <li
      data-testid={`exception-card-${item.id}`}
      className={`space-y-2 rounded-xl border border-(--border-subtle) bg-(--bg-card) p-3 ${STRIPE[item.due_state]}`}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <Due item={item} evaluatedAt={evaluatedAt} />
        </div>
        <span className="text-right font-semibold whitespace-nowrap tabular-nums">
          {formatCod(item.cod_amount)}
        </span>
      </div>
      <p className="font-mono text-sm break-all">
        {code(item)}
        <span className="ml-2 font-sans text-xs text-(--text-secondary)">
          {CARRIER_LABEL[item.carrier_code]}
        </span>
      </p>
      <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
        <dt className="text-(--text-secondary)">Loại</dt>
        <dd>{TYPE_LABEL[item.exception_type]}</dd>
        <dt className="text-(--text-secondary)">Trạng thái</dt>
        <dd>{STATUS_LABEL[item.status]}</dd>
        <dt className="text-(--text-secondary)">Tuổi</dt>
        <dd className="tabular-nums">{formatAge(item.created_at, evaluatedAt)}</dd>
        <dt className="text-(--text-secondary)">Giao thất bại</dt>
        <dd className="tabular-nums">{item.failed_attempts} lần</dd>
        <dt className="text-(--text-secondary)">Người xử lý</dt>
        <dd className="min-w-0">
          <Owner item={item} />
        </dd>
      </dl>
      <Actions item={item} />
    </li>
  );
}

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
}: {
  items: ExceptionWorkItem[];
  evaluatedAt: string;
  page: number;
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
          <Card key={item.id} item={item} evaluatedAt={evaluatedAt} />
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
            <th scope="col">Mức gấp</th>
            <th scope="col">Mã vận đơn</th>
            <th scope="col">Loại</th>
            <th scope="col">Trạng thái</th>
            <th scope="col">Tuổi</th>
            <th scope="col" className="text-right">
              COD
            </th>
            <th scope="col" className="text-right">
              Giao thất bại
            </th>
            <th scope="col">Người xử lý</th>
            <th scope="col">Thao tác</th>
          </tr>
        </thead>
        <tbody>
          {items.map((item) => (
            <Row key={item.id} item={item} evaluatedAt={evaluatedAt} />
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
      <FilterControls
        key={`${historyRevision}:${cleared.count}`}
        focusAfterClear={cleared.atRevision === historyRevision}
        filters={filters}
        userId={userId}
        warehouses={warehouses}
        onChange={change}
      />
      <StatusTabs filters={filters} summary={summary} onChange={change} />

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
          <ExceptionWorkboxTable items={items} evaluatedAt={data.evaluatedAt} page={page} />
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
