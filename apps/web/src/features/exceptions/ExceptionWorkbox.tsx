'use client';

import React, { useState } from 'react';
import { Sheet } from '@/components/ui/sheet';
import { motion, useReducedMotion } from 'framer-motion';
import { RefreshCw, SlidersHorizontal, AlertTriangle } from 'lucide-react';
import type { ExceptionWorkItem } from '@shipde/contracts';
import {
  CorrelationId,
  ErrorPanel,
  ForbiddenPanel,
  LoadingPanel,
} from '@/components/notifications/StatePanels';
import { PAGE_SIZE, WorkboxError, type WorkboxPage } from './exceptions-api';
import { FilterControls } from './FilterControls';
import { isFiltered } from './filter-query';
import {
  CARRIER_LABEL,
  DUE_BADGE,
  SHIPMENT_STATUS_LABEL,
  STATUS_LABEL,
  TYPE_LABEL,
  formatAge,
  formatCod,
  formatDateTime,
} from './labels';
import type { Lookup } from './session-end';
import { NO_FILTERS, useExceptionWorkbox } from './useExceptionWorkbox';

const FORBIDDEN_LINKS = [{ href: '/', label: 'Về bảng điều khiển' }];

function Row({
  item,
  evaluatedAt,
  selected,
  onSelect,
}: {
  item: ExceptionWorkItem;
  evaluatedAt: string;
  selected: boolean;
  onSelect: () => void;
}) {
  const due = DUE_BADGE[item.due_state];
  return (
    <tr
      className={selected ? 'bg-(--primary-subtle)' : undefined}
      data-testid={`exception-row-${item.id}`}
    >
      <td className="sticky left-0 bg-(--bg-card)">
        <span className={due.className}>{due.label}</span>
        <span className="block text-xs text-(--text-secondary) tabular-nums">
          Hạn {formatDateTime(item.deadline_at)}
        </span>
      </td>
      <td>
        {/* The contract allows an empty code; a dash keeps the cell readable. */}
        <button
          type="button"
          className="font-mono whitespace-nowrap font-semibold text-(--primary) underline-offset-2 hover:underline"
          aria-haspopup="dialog"
          onClick={onSelect}
        >
          {item.tracking_code.trim() || 'Xem ngoại lệ'}
        </button>
        <span className="block text-xs text-(--text-secondary)">
          {CARRIER_LABEL[item.carrier_code]}
        </span>
      </td>
      <td>{TYPE_LABEL[item.exception_type]}</td>
      <td>
        <span className="badge-info">{STATUS_LABEL[item.status]}</span>
        <span className="block text-xs text-(--text-secondary)">
          Vận đơn: {SHIPMENT_STATUS_LABEL[item.shipment_status]}
        </span>
      </td>
      <td className="tabular-nums">{formatAge(item.created_at, evaluatedAt)}</td>
      <td className="text-right tabular-nums">{formatCod(item.cod_amount)}</td>
      <td className="text-right tabular-nums">{item.failed_attempts}</td>
      <td>
        {item.assigned_to ? (
          <span>Đã phân công</span>
        ) : (
          <span className="text-(--text-secondary)">Chưa phân công</span>
        )}
      </td>
    </tr>
  );
}

export function ExceptionWorkboxTable({
  items,
  evaluatedAt,
  page,
}: {
  items: WorkboxPage['items'];
  evaluatedAt: string;
  page: number;
}) {
  const [selected, setSelected] = useState<WorkboxPage['items'][number] | null>(null);
  const reduced = useReducedMotion();
  return (
    // Keyboard-focusable named scroll region (axe scrollable-region-focusable): at 390px the
    // table overflows sideways inside this region rather than scrolling the document.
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
            <th scope="col" className="sticky left-0 bg-(--bg-subtle)">
              Mức gấp
            </th>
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
          </tr>
        </thead>
        <tbody>
          {items.map((item) => (
            <Row
              key={item.id}
              item={item}
              evaluatedAt={evaluatedAt}
              selected={selected?.id === item.id}
              onSelect={() => setSelected(item)}
            />
          ))}
        </tbody>
      </table>
      <Sheet
        open={!!selected}
        variant="detail"
        onOpenChange={() => setSelected(null)}
        title="Chi tiết ngoại lệ"
      >
        {selected && (
          <motion.div
            initial={reduced ? false : { x: 16, opacity: 0 }}
            animate={{ x: 0, opacity: 1 }}
            transition={{ duration: reduced ? 0 : 0.2, ease: 'easeOut' }}
            className="space-y-5 p-5"
          >
            <p className="font-mono text-xl font-semibold">
              {selected.tracking_code || 'Chưa có mã'}
            </p>
            <span className={DUE_BADGE[selected.due_state].className}>
              {DUE_BADGE[selected.due_state].label}
            </span>
            <dl className="grid grid-cols-[auto_1fr] gap-3 text-sm [&>dd]:text-right">
              <dt>Hạn xử lý</dt>
              <dd>{formatDateTime(selected.deadline_at)}</dd>
              <dt>Loại ngoại lệ</dt>
              <dd>{TYPE_LABEL[selected.exception_type]}</dd>
              <dt>Trạng thái</dt>
              <dd>{STATUS_LABEL[selected.status]}</dd>
              <dt>Tiền COD</dt>
              <dd className="tabular-nums">{formatCod(selected.cod_amount)}</dd>
            </dl>
            <div className="flex flex-wrap gap-2">
              <a className="btn-primary" href={`/exceptions/${selected.id}/assignment`}>
                Phân công
              </a>
              <a className="btn-secondary" href={`/shipments/${selected.shipment_id}/tracking`}>
                Xem hành trình
              </a>
              {selected.exception_type === 'DELIVERY_FAIL' && (
                <a
                  className="btn-secondary"
                  href={`/exceptions/${selected.id}/redelivery${selected.version ? '?version=' + selected.version : ''}`}
                >
                  Yêu cầu giao lại
                </a>
              )}
            </div>
          </motion.div>
        )}
      </Sheet>
    </div>
  );
}

/** SCR-EXC-01 exception workbox, list part (FEAT-EXC-02 Slice B). Read-only. */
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
    historyVersion,
  } = useExceptionWorkbox(token, onSessionInvalid);
  // Changed by every clear, so the filter inputs restart empty (FilterControls).
  const [formKey, setFormKey] = useState(0);
  const [periodVersion, setPeriodVersion] = useState(0);

  const [showFilters, setShowFilters] = useState(
    () => typeof window !== 'undefined' && window.matchMedia('(min-width: 768px)').matches
  );
  const title = <h1 className="text-2xl font-bold">Ngoại lệ</h1>;
  if (locked || access === 'forbidden') {
    // A missing permission on two good answers is not an error and has no lookup code.
    const shown = locked ?? accessError ?? new WorkboxError('forbidden', '');
    return (
      <>
        {title}
        <ForbiddenPanel
          message={shown.message}
          correlationId={shown.correlationId || null}
          links={FORBIDDEN_LINKS}
        />
      </>
    );
  }
  // The page swaps to the sign-in panel once the session is dropped.
  if (access === 'session' || error?.kind === 'session') return null;

  const filtered = isFiltered(filters);
  const items = data?.items ?? [];
  const clearFilters = () => {
    setFilters(NO_FILTERS);
    setFormKey((n) => n + 1);
  };
  let emptyTitle = 'Không có ngoại lệ nào đang mở';
  if (page > 1) emptyTitle = 'Trang này không còn ngoại lệ nào';
  else if (filtered) emptyTitle = 'Không có ngoại lệ nào khớp bộ lọc';

  if (access === 'unavailable') {
    return (
      <>
        {title}
        <ErrorPanel
          title="Không kiểm tra được quyền truy cập"
          // loadAccess gives every unavailable answer the failed request's lookup code (round 6).
          error={accessError ?? new WorkboxError('unavailable', '')}
          onRetry={retry}
        />
      </>
    );
  }

  return (
    <div className="space-y-4">
      <header className="flex flex-wrap items-center gap-2">
        {title}
        <select
          aria-label="Tuổi ngoại lệ"
          className="modern-input w-auto"
          value={filters.min_age_hours !== undefined ? 'custom' : (filters.max_age_hours ?? '')}
          onChange={(event) => {
            const next = { ...filters };
            delete next.min_age_hours;
            delete next.max_age_hours;
            if (event.target.value) next.max_age_hours = Number(event.target.value);
            setFilters(next);
            setPeriodVersion((n) => n + 1);
          }}
        >
          <option value="">Mọi thời điểm</option>
          <option value="24">24 giờ qua</option>
          <option value="168">7 ngày qua</option>
          <option value="720">30 ngày qua</option>
          {(filters.min_age_hours !== undefined ||
            (filters.max_age_hours !== undefined &&
              ![24, 168, 720].includes(filters.max_age_hours))) && (
            <option value={filters.min_age_hours !== undefined ? 'custom' : filters.max_age_hours}>
              Tuổi tùy chọn
            </option>
          )}
        </select>
        <button
          type="button"
          className="btn-secondary"
          aria-expanded={showFilters}
          aria-controls="workbox-filters"
          onClick={() => setShowFilters(!showFilters)}
        >
          <SlidersHorizontal size={15} />
          Bộ lọc{filtered ? ' •' : ''}
        </button>
        <div className="ml-auto flex items-center gap-2">
          {data && (
            <time
              dateTime={data.evaluatedAt}
              title={formatDateTime(data.evaluatedAt)}
              className="text-xs tabular-nums"
            >
              {formatDateTime(data.evaluatedAt).split(' ')[0]}
            </time>
          )}
          <button
            type="button"
            aria-label="Làm mới"
            className="shell-icon-button"
            onClick={retry}
            disabled={loading}
          >
            <RefreshCw size={16} />
          </button>
        </div>
      </header>
      <div id="workbox-filters" hidden={!showFilters}>
        <FilterControls
          key={[formKey, historyVersion, periodVersion].join(':')}
          focusAfterClear={formKey > 0 && showFilters}
          filters={filters}
          userId={userId}
          onChange={setFilters}
          onClear={clearFilters}
        />
      </div>

      {loading ? (
        <LoadingPanel label="Đang tải hộp việc ngoại lệ" />
      ) : error?.kind === 'validation' ? (
        <section role="alert" data-testid="state-validation" className="modern-card space-y-3 p-6">
          <h2 className="flex items-center gap-2 font-semibold">
            <AlertTriangle aria-hidden="true" className="h-5 w-5 text-(--status-warn-text)" />
            Không áp dụng được bộ lọc
          </h2>
          <p className="text-sm text-(--text-secondary)">{error.message}</p>
          <CorrelationId value={error.correlationId} />
          <button type="button" className="btn-primary" onClick={clearFilters}>
            Xoá bộ lọc
          </button>
        </section>
      ) : error ? (
        <ErrorPanel title="Không tải được hộp việc ngoại lệ" error={error} onRetry={retry} />
      ) : items.length === 0 || !data ? (
        <section data-testid="state-empty" className="modern-card space-y-3 p-6 text-center">
          <h2 className="font-semibold">{emptyTitle}</h2>

          {page > 1 && (
            <button type="button" className="btn-secondary" onClick={() => setPage(page - 1)}>
              Về trang trước
            </button>
          )}
          {page === 1 && filtered && (
            <button type="button" className="btn-primary" onClick={clearFilters}>
              Xoá bộ lọc
            </button>
          )}
          {page === 1 && !filtered && (
            <>
              <button type="button" className="btn-primary" onClick={retry}>
                Tải ngoại lệ
              </button>
            </>
          )}
        </section>
      ) : (
        <ExceptionWorkboxTable items={items} evaluatedAt={data.evaluatedAt} page={page} />
      )}

      <nav aria-label="Phân trang" className="flex items-center justify-end gap-3 text-sm">
        <button
          type="button"
          className="btn-secondary"
          disabled={loading || page <= 1}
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
          disabled={loading || items.length < PAGE_SIZE}
          onClick={() => setPage(page + 1)}
        >
          Trang sau
        </button>
      </nav>
    </div>
  );
}
