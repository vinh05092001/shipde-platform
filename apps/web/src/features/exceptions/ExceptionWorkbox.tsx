'use client';

import React from 'react';
import { AlertTriangle } from 'lucide-react';
import type { ExceptionWorkItem } from '@shipde/contracts';
import {
  CorrelationId,
  ErrorPanel,
  ForbiddenPanel,
  LoadingPanel,
} from '@/components/notifications/StatePanels';
import { PAGE_SIZE, WorkboxError, type WorkboxFilters } from './exceptions-api';
import {
  CARRIER_LABEL,
  DUE_BADGE,
  SHIPMENT_STATUS_LABEL,
  STATUSES,
  STATUS_LABEL,
  TYPES,
  TYPE_LABEL,
  formatAge,
  formatCod,
  formatDateTime,
} from './labels';
import type { Lookup } from './session-end';
import { NO_FILTERS, useExceptionWorkbox } from './useExceptionWorkbox';

const FORBIDDEN_LINKS = [{ href: '/', label: 'Về bảng điều khiển' }];

function Row({ item, evaluatedAt }: { item: ExceptionWorkItem; evaluatedAt: string }) {
  const due = DUE_BADGE[item.due_state];
  return (
    <tr data-testid={`exception-row-${item.id}`}>
      <td>
        <span className={due.className}>{due.label}</span>
        <span className="block text-xs text-(--text-secondary) tabular-nums">
          Hạn {formatDateTime(item.deadline_at)}
        </span>
      </td>
      <td>
        {/* The contract allows an empty code; a dash keeps the cell readable. */}
        <span className="font-mono break-all">
          {item.tracking_code.trim() === '' ? '—' : item.tracking_code}
        </span>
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
      <td className="tabular-nums">{formatAge(item.created_at, evaluatedAt)}</td>
      <td className="text-right tabular-nums">{formatCod(item.cod_amount)}</td>
      <td className="text-right tabular-nums">{item.failed_attempts}</td>
      <td>
        {item.assigned_to ? (
          <span className="font-mono text-xs break-all">{item.assigned_to}</span>
        ) : (
          <span className="text-(--text-secondary)">Chưa có người xử lý</span>
        )}
      </td>
    </tr>
  );
}

function Select<T extends string>(props: {
  label: string;
  all: string;
  value: '' | T;
  options: readonly T[];
  names: Record<T, string>;
  onChange: (value: '' | T) => void;
}) {
  return (
    <label className="flex flex-col gap-1 text-sm font-semibold">
      {props.label}
      <select
        className="modern-input"
        value={props.value}
        onChange={(event) => props.onChange(event.target.value as '' | T)}
      >
        <option value="">{props.all}</option>
        {props.options.map((code) => (
          <option key={code} value={code}>
            {props.names[code]}
          </option>
        ))}
      </select>
    </label>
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
  } = useExceptionWorkbox(token, onSessionInvalid);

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

  const filtered = filters.type !== '' || filters.status !== '';
  const items = data?.items ?? [];
  const clearFilters = () => setFilters(NO_FILTERS);
  let emptyTitle = 'Không có ngoại lệ nào đang mở';
  if (page > 1) emptyTitle = 'Trang này không còn ngoại lệ nào';
  else if (filtered) emptyTitle = 'Không có ngoại lệ nào khớp bộ lọc';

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

  return (
    <div className="space-y-4">
      <form
        className="flex flex-wrap items-end gap-3"
        aria-label="Lọc hộp việc ngoại lệ"
        onSubmit={(event) => event.preventDefault()}
      >
        <Select
          label="Loại ngoại lệ"
          all="Tất cả loại"
          value={filters.type}
          options={TYPES}
          names={TYPE_LABEL}
          onChange={(type) => setFilters({ ...filters, type } as WorkboxFilters)}
        />
        <Select
          label="Trạng thái xử lý"
          all="Đang xử lý (mặc định)"
          value={filters.status}
          options={STATUSES}
          names={STATUS_LABEL}
          onChange={(status) => setFilters({ ...filters, status } as WorkboxFilters)}
        />
        {filtered && (
          <button type="button" className="btn-secondary" onClick={clearFilters}>
            Xoá bộ lọc
          </button>
        )}
      </form>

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
          <button type="button" className="btn-secondary" onClick={clearFilters}>
            Xoá bộ lọc và tải lại
          </button>
        </section>
      ) : error ? (
        <ErrorPanel title="Không tải được hộp việc ngoại lệ" error={error} onRetry={retry} />
      ) : items.length === 0 || !data ? (
        <section data-testid="state-empty" className="modern-card space-y-3 p-6 text-center">
          <h2 className="font-semibold">{emptyTitle}</h2>
          <p className="text-sm text-(--text-secondary)">
            Vận đơn chậm lấy, kẹt tuyến hoặc giao thất bại sẽ hiện ở đây, việc gấp nhất ở trên cùng.
          </p>
          {page > 1 && (
            <button type="button" className="btn-secondary" onClick={() => setPage(page - 1)}>
              Về trang trước
            </button>
          )}
          {page === 1 && filtered && (
            <button type="button" className="btn-secondary" onClick={clearFilters}>
              Xoá bộ lọc
            </button>
          )}
          {page === 1 && !filtered && (
            <>
              <p className="text-sm text-(--text-secondary)">
                Hiện chưa cần xử lý gì. Tải lại sau để xem ngoại lệ mới phát sinh.
              </p>
              <button type="button" className="btn-secondary" onClick={retry}>
                Tải lại hộp việc
              </button>
            </>
          )}
        </section>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-(--border-subtle) bg-(--bg-card)">
          <table className="modern-table" data-testid="exception-table">
            <caption className="sr-only">
              Ngoại lệ giao hàng, hạn gần nhất trước, trang {page}
            </caption>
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
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <Row key={item.id} item={item} evaluatedAt={data.evaluatedAt} />
              ))}
            </tbody>
          </table>
        </div>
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
