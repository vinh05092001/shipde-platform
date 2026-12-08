'use client';

import React, { useCallback, useMemo, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import type { ExpectedReturn } from '@shipde/contracts';
import { PackageCheck, RefreshCw, ScanLine } from 'lucide-react';
import { ShellTargets } from '@/components/shell/AppShell';
import { ErrorPanel, ForbiddenPanel, LoadingPanel } from '@/components/notifications/StatePanels';
import type { SessionInvalid } from '@/features/cod-ledger/SessionScreen';
import { useSessionRequest } from '@/features/cod-ledger/useSessionRequest';
import {
  loadExpectedReturns,
  PAGE_SIZES,
  queueSearch,
  readQueueParams,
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

function formatLocation(item: Pick<ExpectedReturn, 'warehouse_id' | 'branch_id'>): string {
  return item.warehouse_id || item.branch_id
    ? [item.warehouse_id, item.branch_id].filter(Boolean).join(' · ')
    : 'Chưa gắn kho';
}

function StatusBadge({ status }: { status: ExpectedReturn['current_status'] }) {
  return (
    <span
      className={
        status === 'RETURNED'
          ? 'inline-flex items-center rounded-full border border-(--status-warn-border) bg-(--status-warn-bg) px-2.5 py-0.5 text-xs font-semibold text-(--status-warn-text)'
          : 'inline-flex items-center rounded-full border border-(--status-info-border) bg-(--status-info-bg) px-2.5 py-0.5 text-xs font-semibold text-(--status-info-text)'
      }
    >
      {RETURN_STATUS_LABELS[status]}
    </span>
  );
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
  const canReceive = React.useContext(ShellTargets).some((target) => target.id === 'returns');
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
        <h2 className="font-semibold">Không có kiện hoàn chờ nhập</h2>
        {canReceive && (
          <Link href="/returns/scan" className="btn-primary inline-flex items-center gap-1.5">
            <ScanLine aria-hidden="true" className="h-4 w-4" />
            Quét hàng hoàn
          </Link>
        )}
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

      <table aria-labelledby="expected-returns-heading" className="w-full text-left text-sm">
        <thead className="text-(--text-secondary)">
          <tr>
            <th scope="col" className="pb-2 pr-3 text-left">
              Mã vận đơn
            </th>
            <th scope="col" className="hidden pb-2 px-2 text-left md:table-cell">
              Mã đơn hàng
            </th>
            <th scope="col" className="hidden pb-2 px-2 text-left md:table-cell">
              Hãng
            </th>
            <th scope="col" className="hidden pb-2 px-2 text-left md:table-cell">
              Trạng thái hoàn
            </th>
            <th scope="col" className="hidden pb-2 px-2 text-left md:table-cell">
              Kho / Chi nhánh
            </th>
            <th scope="col" className="hidden pb-2 px-2 text-left md:table-cell">
              Bắt đầu hoàn
            </th>
            <th scope="col" className="hidden pb-2 px-2 text-left md:table-cell">
              Dự kiến về kho
            </th>
            <th scope="col" className="pb-2 pl-2 text-right">
              Thao tác
            </th>
          </tr>
        </thead>
        <tbody>
          {data.items.map((item) => (
            <tr
              key={item.shipment_id}
              data-testid={`expected-return-${item.shipment_id}`}
              className="border-t border-(--border-subtle)"
            >
              <td className="py-3 pr-3 align-top md:align-middle">
                <span className="font-mono font-semibold break-all md:break-normal md:whitespace-nowrap">
                  {item.tracking_code}
                </span>
                <dl className="mt-2 space-y-1 text-xs md:hidden">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                    <dt className="text-(--text-secondary)">Mã đơn hàng</dt>
                    <dd className="tabular-nums">{item.order_code}</dd>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                    <dt className="text-(--text-secondary)">Hãng</dt>
                    <dd className="font-semibold">{item.carrier_code}</dd>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                    <dt className="text-(--text-secondary)">Trạng thái hoàn</dt>
                    <dd>
                      <StatusBadge status={item.current_status} />
                    </dd>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                    <dt className="text-(--text-secondary)">Kho / Chi nhánh</dt>
                    <dd className="text-(--text-secondary)">{formatLocation(item)}</dd>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                    <dt className="text-(--text-secondary)">Bắt đầu hoàn</dt>
                    <dd className="tabular-nums text-(--text-secondary)">
                      {formatOptionalDate(item.returning_since)}
                    </dd>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                    <dt className="text-(--text-secondary)">Dự kiến về kho</dt>
                    <dd className="tabular-nums text-(--text-secondary)">
                      {formatOptionalDate(item.expected_return_at)}
                    </dd>
                  </div>
                </dl>
              </td>
              <td className="hidden py-3 px-2 tabular-nums md:table-cell">{item.order_code}</td>
              <td className="hidden py-3 px-2 font-semibold md:table-cell">{item.carrier_code}</td>
              <td className="hidden py-3 px-2 md:table-cell">
                <StatusBadge status={item.current_status} />
              </td>
              <td className="hidden py-3 px-2 text-xs text-(--text-secondary) md:table-cell">
                {formatLocation(item)}
              </td>
              <td className="hidden py-3 px-2 tabular-nums text-(--text-secondary) md:table-cell">
                {formatOptionalDate(item.returning_since)}
              </td>
              <td className="hidden py-3 px-2 tabular-nums text-(--text-secondary) md:table-cell">
                {formatOptionalDate(item.expected_return_at)}
              </td>
              <td className="py-3 pl-2 text-right align-top md:align-middle">
                <Link
                  href={`/shipments/${encodeURIComponent(item.shipment_id)}/tracking`}
                  aria-label={`Xem hành trình ${item.tracking_code}`}
                  className="btn-secondary px-3 sm:px-4 whitespace-nowrap"
                >
                  Xem hành trình
                </Link>
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <div className="flex flex-wrap items-center justify-end gap-3 border-t border-(--border-subtle) pt-3">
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
  const router = useRouter();
  const pathname = usePathname();
  const { page, pageSize } = readQueueParams(useSearchParams()?.toString() ?? '');
  const navigate = useCallback(
    (nextPage: number, nextSize: ExpectedReturnsPageSize) =>
      router.push(`${pathname}${queueSearch(nextPage, nextSize)}`, { scroll: false }),
    [pathname, router]
  );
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
          <label htmlFor="expected-returns-page-size" className="sr-only">
            Hiển thị mỗi trang
          </label>
          <select
            id="expected-returns-page-size"
            value={pageSize}
            onChange={(event) => navigate(1, Number(event.target.value) as ExpectedReturnsPageSize)}
            className="min-h-10 rounded-lg border border-(--border-subtle) bg-(--bg-card) px-3 py-2 text-sm font-medium text-(--text-primary) tabular-nums"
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
          className="btn-secondary min-h-10 px-3"
          aria-busy={loading}
          aria-label="Làm mới danh sách"
          title="Làm mới danh sách"
          onClick={() => {
            if (!loading) setAttempt((current) => current + 1);
          }}
        >
          <RefreshCw
            aria-hidden="true"
            className={`h-4 w-4 ${loading ? 'motion-safe:animate-spin' : ''}`}
          />
        </button>
      </div>

      {loading && <LoadingPanel label="Đang tải danh sách kiện hoàn chờ nhập kho…" />}
      {!loading && data && (
        <QueueTable
          data={data}
          onPrev={() => navigate(Math.max(1, page - 1), pageSize)}
          onNext={() => navigate(page + 1, pageSize)}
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
