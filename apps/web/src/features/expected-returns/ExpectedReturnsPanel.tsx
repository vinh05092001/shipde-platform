'use client';

import React, { useMemo, useState } from 'react';
import Link from 'next/link';
import { PackageCheck, RefreshCw } from 'lucide-react';
import { ErrorPanel, ForbiddenPanel, LoadingPanel } from '@/components/notifications/StatePanels';
import type { SessionInvalid } from '@/features/cod-ledger/SessionScreen';
import { useSessionRequest } from '@/features/cod-ledger/useSessionRequest';
import {
  loadExpectedReturns,
  PAGE_SIZES,
  RETURN_STATUS_LABELS,
  type ExpectedReturnsPage,
  type ExpectedReturnsPageSize,
} from './expected-returns-api';

const countFmt = new Intl.NumberFormat('vi-VN');
const dateTimeFmt = new Intl.DateTimeFormat('vi-VN', {
  dateStyle: 'short',
  timeStyle: 'short',
});

function formatOptionalDate(iso: string | null): string {
  if (!iso) return 'Chưa có';
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? 'Chưa rõ' : dateTimeFmt.format(date);
}

function QueueTable({
  data,
  onPrev,
  onNext,
}: {
  data: ExpectedReturnsPage;
  onPrev: () => void;
  onNext: () => void;
}) {
  const totalPages = Math.max(1, Math.ceil(data.total / data.pageSize));
  const hasPrev = data.page > 1;
  const hasNext = data.page < totalPages;

  if (data.total === 0) {
    return (
      <section
        role="status"
        data-testid="expected-returns-empty"
        className="modern-card space-y-3 p-6 text-center"
      >
        <PackageCheck aria-hidden="true" className="mx-auto h-8 w-8 text-(--status-ok-text)" />
        <h2 className="font-semibold">Chưa có kiện hàng hoàn nào đang chờ nhập kho</h2>
        <p className="text-sm text-(--text-secondary)">
          Danh sách tự động cập nhật khi hãng báo vận đơn chuyển hoàn và kho chưa xác nhận nhận
          hàng.
        </p>
      </section>
    );
  }

  return (
    <section
      aria-labelledby="expected-returns-heading"
      className="modern-card space-y-4 p-4 sm:p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="expected-returns-heading" className="font-semibold">
          Kiện hoàn chờ nhập kho
        </h2>
        <p
          data-testid="expected-returns-summary"
          className="text-sm text-(--text-secondary) tabular-nums"
        >
          Trang {data.page}/{totalPages} · {countFmt.format(data.total)} kiện chờ nhập hoàn
        </p>
      </div>

      <div className="overflow-x-auto">
        <table aria-labelledby="expected-returns-heading" className="w-full min-w-max text-sm">
          <thead className="text-(--text-secondary)">
            <tr>
              <th scope="col" className="pb-2 pr-3 text-left">
                Mã vận đơn
              </th>
              <th scope="col" className="pb-2 px-2 text-left">
                Mã đơn hàng
              </th>
              <th scope="col" className="pb-2 px-2 text-left">
                Hãng
              </th>
              <th scope="col" className="pb-2 px-2 text-left">
                Trạng thái hoàn
              </th>
              <th scope="col" className="pb-2 px-2 text-left">
                Kho / Chi nhánh
              </th>
              <th scope="col" className="pb-2 px-2 text-left">
                Bắt đầu hoàn
              </th>
              <th scope="col" className="pb-2 px-2 text-left">
                Dự kiến về kho
              </th>
              <th scope="col" className="pb-2 pl-2 text-right">
                Thao tác
              </th>
            </tr>
          </thead>
          <tbody>
            {data.items.map((item) => (
              <tr key={item.shipment_id} className="border-t border-(--border-subtle)">
                <th scope="row" className="py-2.5 pr-3 text-left font-mono font-semibold">
                  {item.tracking_code}
                </th>
                <td className="py-2.5 px-2 tabular-nums">{item.order_code}</td>
                <td className="py-2.5 px-2 font-semibold">{item.carrier_code}</td>
                <td className="py-2.5 px-2">
                  <span
                    className={
                      item.current_status === 'RETURNED'
                        ? 'inline-flex items-center rounded-full border border-(--status-warn-border) bg-(--status-warn-bg) px-2.5 py-0.5 text-xs font-semibold text-(--status-warn-text)'
                        : 'inline-flex items-center rounded-full border border-(--status-info-border) bg-(--status-info-bg) px-2.5 py-0.5 text-xs font-semibold text-(--status-info-text)'
                    }
                  >
                    {RETURN_STATUS_LABELS[item.current_status]}
                  </span>
                </td>
                <td className="py-2.5 px-2 text-xs text-(--text-secondary)">
                  {item.warehouse_id || item.branch_id
                    ? [item.warehouse_id, item.branch_id].filter(Boolean).join(' · ')
                    : 'Chưa gắn kho'}
                </td>
                <td className="py-2.5 px-2 tabular-nums text-(--text-secondary)">
                  {formatOptionalDate(item.returning_since)}
                </td>
                <td className="py-2.5 px-2 tabular-nums text-(--text-secondary)">
                  {formatOptionalDate(item.expected_return_at)}
                </td>
                <td className="py-2.5 pl-2 text-right">
                  <Link
                    href={`/shipments/${encodeURIComponent(item.shipment_id)}/tracking`}
                    className="text-xs font-semibold underline"
                  >
                    Xem hành trình
                  </Link>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-(--border-subtle) pt-3">
        <span className="text-xs text-(--text-secondary)">
          Sắp xếp theo vận đơn cũ nhất trước để ưu tiên xử lý kiện hoàn lâu ngày.
        </span>
        <div className="flex items-center gap-2">
          <button type="button" className="btn-secondary" disabled={!hasPrev} onClick={onPrev}>
            Trang trước
          </button>
          <button type="button" className="btn-secondary" disabled={!hasNext} onClick={onNext}>
            Trang sau
          </button>
        </div>
      </div>
    </section>
  );
}

export function ExpectedReturnsPanel({
  token,
  onSessionInvalid,
}: {
  token: string;
  onSessionInvalid: SessionInvalid;
}) {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<ExpectedReturnsPageSize>(50);
  const [attempt, setAttempt] = useState(0);
  const query = useMemo(() => ({ page, pageSize, attempt }), [page, pageSize, attempt]);

  const { loading, data, failure } = useSessionRequest(
    token,
    query,
    loadExpectedReturns,
    onSessionInvalid
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2 text-sm">
          <label htmlFor="expected-returns-page-size" className="text-(--text-secondary)">
            Hiển thị mỗi trang
          </label>
          <select
            id="expected-returns-page-size"
            value={pageSize}
            disabled={loading}
            onChange={(event) => {
              setPageSize(Number(event.target.value) as ExpectedReturnsPageSize);
              setPage(1);
            }}
            className="rounded-lg border border-(--border-subtle) px-2.5 py-1.5 text-sm tabular-nums"
          >
            {PAGE_SIZES.map((size) => (
              <option key={size} value={size}>
                {size} kiện
              </option>
            ))}
          </select>
        </div>
        <button
          type="button"
          className="btn-secondary"
          disabled={loading}
          onClick={() => setAttempt((current) => current + 1)}
        >
          <RefreshCw aria-hidden="true" className="mr-1.5 inline h-4 w-4" />
          Làm mới danh sách
        </button>
      </div>

      {loading && <LoadingPanel label="Đang tải danh sách kiện hoàn chờ nhập kho…" />}
      {!loading && data && (
        <QueueTable
          data={data}
          onPrev={() => setPage((current) => Math.max(1, current - 1))}
          onNext={() => setPage((current) => current + 1)}
        />
      )}
      {!loading && !data && failure && failure.error.kind === 'forbidden' && (
        <ForbiddenPanel
          message="Vai trò của bạn chưa được cấp quyền xem danh sách hàng hoàn chờ nhập kho."
          correlationId={failure.correlationId}
          links={[{ href: '/', label: 'Về bảng điều khiển' }]}
        />
      )}
      {!loading && !data && failure && failure.error.kind !== 'forbidden' && (
        <ErrorPanel
          title="Chưa tải được danh sách hàng hoàn chờ nhập kho"
          error={{
            message: 'Hãy thử tải lại danh sách.',
            correlationId: failure.correlationId,
          }}
          onRetry={() => setAttempt((current) => current + 1)}
        />
      )}
    </div>
  );
}
