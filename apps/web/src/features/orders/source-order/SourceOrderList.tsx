'use client';

import React, { useContext, useEffect, useState } from 'react';
import Link from 'next/link';
import { PackageSearch } from 'lucide-react';
import type { SourceOrderListResponse } from '@shipde/contracts';
import { ShellTargets } from '@/components/shell/AppShell';
import { EmptyState } from '@/components/ui/EmptyState';
import { OrderIngestionHandoffLink } from '@/features/order-ingestion/OrderIngestionHandoffLink';
import {
  listSourceOrders,
  requestError,
  type OrderRequestError,
  type SourceOrderListFilters,
} from './api';
import { formatVnd } from './form-model';
import { LoadFailure } from './LoadFailure';

export const ORDER_LIST_PAGE_SIZE = 20;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
/** Characters the API rejects in a name filter (it matches the name literally). */
const LIKE_SPECIAL = /[%_\\]/;

type ListState =
  | { kind: 'loading'; key: string }
  | { kind: 'ready'; key: string; data: SourceOrderListResponse }
  | { kind: 'error'; key: string; failure: OrderRequestError };

/** Client-side mirror of the API's list rules, so a bad filter never leaves the browser. */
export function filterErrors(filters: SourceOrderListFilters): Record<string, string> {
  const errors: Record<string, string> = {};
  const code = filters.source_order_code?.trim() ?? '';
  if ([...code].length > 128) errors.source_order_code = 'Mã đơn tối đa 128 ký tự.';
  const name = filters.recipient_name?.trim() ?? '';
  if (name && ([...name].length < 2 || [...name].length > 255))
    errors.recipient_name = 'Tên người nhận từ 2 đến 255 ký tự.';
  else if (LIKE_SPECIAL.test(name))
    errors.recipient_name = 'Tên người nhận không dùng ký tự %, _ hoặc \\.';
  const from = filters.created_from ?? '';
  const to = filters.created_to ?? '';
  if (from && !DATE.test(from)) errors.created_from = 'Chọn ngày hợp lệ.';
  if (to && !DATE.test(to)) errors.created_to = 'Chọn ngày hợp lệ.';
  if (DATE.test(from) && DATE.test(to) && from > to)
    errors.created_to = 'Ngày kết thúc phải từ ngày bắt đầu trở đi.';
  return errors;
}

function hasFilters(filters: SourceOrderListFilters) {
  return Object.values(filters).some((value) => typeof value === 'string' && value.trim() !== '');
}

function formatCreatedAt(iso: string) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString('vi-VN', {
    timeZone: 'Asia/Ho_Chi_Minh',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

const EMPTY_FILTERS: SourceOrderListFilters = {
  source_order_code: '',
  recipient_name: '',
  created_from: '',
  created_to: '',
};

/**
 * SCR-ORD-01 `/orders`: the shop's real source orders from GET /api/v1/orders, newest first, in the
 * reader's scope. Filters are the ones the API serves without extra grants; they stay in memory and
 * never enter the address, because a recipient name is personal data.
 */
export function SourceOrderList() {
  const targets = useContext(ShellTargets);
  const canCreate = targets.some((target) => target.id === 'source-order-new');
  const [draft, setDraft] = useState<SourceOrderListFilters>(EMPTY_FILTERS);
  const [applied, setApplied] = useState<SourceOrderListFilters>(EMPTY_FILTERS);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [page, setPage] = useState(1);
  const [reloadTick, setReloadTick] = useState(0);
  const requestKey = JSON.stringify([applied, page, reloadTick]);
  const [state, setState] = useState<ListState>({ kind: 'loading', key: requestKey });

  useEffect(() => {
    const controller = new AbortController();
    const key = JSON.stringify([applied, page, reloadTick]);
    listSourceOrders(applied, page, ORDER_LIST_PAGE_SIZE, controller.signal)
      .then((data) => {
        if (!controller.signal.aborted) setState({ kind: 'ready', key, data });
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted)
          setState({ kind: 'error', key, failure: requestError(error) });
      });
    return () => controller.abort();
  }, [applied, page, reloadTick]);

  const loading = state.kind === 'loading' || state.key !== requestKey;
  const filtered = hasFilters(applied);

  const apply = (event: React.FormEvent) => {
    event.preventDefault();
    const found = filterErrors(draft);
    setErrors(found);
    if (Object.keys(found).length) return;
    setPage(1);
    setApplied({ ...draft });
  };
  const clear = () => {
    setErrors({});
    setDraft(EMPTY_FILTERS);
    setApplied(EMPTY_FILTERS);
    setPage(1);
  };
  const field = (key: keyof SourceOrderListFilters, label: string, type = 'text') => (
    <label className="flex min-w-0 flex-col gap-1 text-xs text-(--text-secondary)">
      {label}
      <input
        type={type}
        name={key}
        value={draft[key] ?? ''}
        aria-invalid={errors[key] ? true : undefined}
        aria-describedby={errors[key] ? `order-filter-${key}-error` : undefined}
        onChange={(event) => setDraft((prev) => ({ ...prev, [key]: event.target.value }))}
        className="modern-input rounded-md px-3 py-2"
      />
      {errors[key] && (
        <span id={`order-filter-${key}-error`} className="text-(--status-risk-text)">
          {errors[key]}
        </span>
      )}
    </label>
  );

  return (
    <section className="space-y-4" data-testid="source-order-list">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-(--text-primary)">Đơn hàng</h1>
          <p className="text-sm text-(--text-secondary)">
            Đơn nguồn của shop trong phạm vi bạn được xem, mới nhất trước.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <OrderIngestionHandoffLink />
          {canCreate && (
            <Link href="/orders/new" className="btn-primary">
              Tạo đơn thủ công
            </Link>
          )}
        </div>
      </header>

      <form
        onSubmit={apply}
        aria-label="Lọc đơn hàng"
        className="modern-card grid gap-3 p-4 sm:grid-cols-2 lg:grid-cols-5"
      >
        {field('source_order_code', 'Mã đơn nguồn')}
        {field('recipient_name', 'Tên người nhận')}
        {field('created_from', 'Tạo từ ngày', 'date')}
        {field('created_to', 'Đến ngày', 'date')}
        <div className="flex items-end gap-2">
          <button type="submit" className="btn-primary">
            Lọc
          </button>
          {(filtered || hasFilters(draft)) && (
            <button type="button" className="btn-secondary" onClick={clear}>
              Xóa bộ lọc
            </button>
          )}
        </div>
      </form>

      {loading && (
        <p role="status" data-testid="source-order-list-loading" className="text-sm">
          Đang tải danh sách đơn hàng...
        </p>
      )}

      {!loading && state.kind === 'error' && (
        <LoadFailure
          failure={state.failure}
          permission="order:view"
          notFound="Không tìm thấy danh sách đơn hàng."
          onRetry={() => setReloadTick((tick) => tick + 1)}
        />
      )}

      {!loading && state.kind === 'ready' && state.data.data.length === 0 && (
        <EmptyState
          icon={PackageSearch}
          testId="source-order-list-empty"
          title={
            filtered
              ? 'Không có đơn khớp bộ lọc'
              : page > 1
                ? 'Trang này không còn đơn'
                : 'Chưa có đơn hàng'
          }
          description={
            filtered
              ? 'Thử bỏ bớt điều kiện lọc hoặc đổi khoảng ngày.'
              : page > 1
                ? 'Quay lại trang đầu để xem các đơn mới nhất.'
                : 'Đơn tạo thủ công hoặc nhận từ OMS/POS sẽ hiện ở đây.'
          }
        >
          <div className="flex flex-wrap gap-2">
            {filtered && (
              <button type="button" className="btn-secondary" onClick={clear}>
                Xóa bộ lọc
              </button>
            )}
            {!filtered && page > 1 && (
              <button type="button" className="btn-secondary" onClick={() => setPage(1)}>
                Về trang đầu
              </button>
            )}
            {!filtered && page === 1 && canCreate && (
              <Link href="/orders/new" className="btn-primary">
                Tạo đơn thủ công
              </Link>
            )}
          </div>
        </EmptyState>
      )}

      {!loading && state.kind === 'ready' && state.data.data.length > 0 && (
        <div className="modern-card space-y-3 p-4">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm" data-testid="source-order-table">
              <caption className="sr-only">Danh sách đơn hàng, trang {page}</caption>
              <thead>
                <tr className="border-b border-(--border-subtle) text-xs text-(--text-secondary)">
                  <th scope="col" className="py-2 pr-3">
                    Mã đơn nguồn
                  </th>
                  <th scope="col" className="py-2 pr-3">
                    Người nhận
                  </th>
                  <th scope="col" className="py-2 pr-3">
                    Khu vực
                  </th>
                  <th scope="col" className="py-2 pr-3 text-right">
                    COD
                  </th>
                  <th scope="col" className="py-2">
                    Ngày tạo
                  </th>
                </tr>
              </thead>
              <tbody>
                {state.data.data.map((order) => (
                  <tr
                    key={order.id}
                    data-testid={`source-order-row-${order.id}`}
                    className="border-b border-(--border-subtle) last:border-0"
                  >
                    <td className="py-2 pr-3">
                      <Link
                        href={`/orders/${encodeURIComponent(order.id)}`}
                        className="font-mono text-(--primary) underline-offset-2 hover:underline"
                      >
                        {order.source_order_code}
                      </Link>
                      <span className="block text-xs text-(--text-secondary)">
                        {order.source_system === 'MANUAL' ? 'Nhập tay' : order.source_system}
                      </span>
                    </td>
                    <td className="py-2 pr-3">
                      {order.recipient.name}
                      <span className="block font-mono text-xs text-(--text-secondary)">
                        {order.recipient.phone}
                      </span>
                    </td>
                    <td className="py-2 pr-3">
                      {[order.district, order.province].filter(Boolean).join(', ')}
                    </td>
                    <td className="py-2 pr-3 text-right tabular-nums">
                      {formatVnd(order.expected_cod_vnd)}
                    </td>
                    <td className="py-2 tabular-nums">{formatCreatedAt(order.created_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <nav
            aria-label="Phân trang đơn hàng"
            className="flex flex-wrap items-center justify-between gap-2 text-sm"
          >
            <span className="text-(--text-secondary)">Trang {page}</span>
            <div className="flex gap-2">
              <button
                type="button"
                className="btn-secondary"
                disabled={page <= 1}
                onClick={() => setPage((current) => Math.max(1, current - 1))}
              >
                Trang trước
              </button>
              <button
                type="button"
                className="btn-secondary"
                disabled={!state.data.meta.has_more}
                onClick={() => setPage((current) => current + 1)}
              >
                Trang sau
              </button>
            </div>
          </nav>
        </div>
      )}
    </section>
  );
}
