'use client';

import React, { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { Activity, RefreshCw, ShieldCheck } from 'lucide-react';
import { ErrorPanel, ForbiddenPanel, LoadingPanel } from '@/components/notifications/StatePanels';
import type { SessionInvalid } from '@/features/cod-ledger/SessionScreen';
import { useSessionRequest } from '@/features/cod-ledger/useSessionRequest';
import {
  CIRCUIT_STATE_LABELS,
  DEFAULT_ISOLATION_PAGE_SIZE,
  ISOLATION_PAGE_SIZES,
  isolationViewParams,
  loadCarrierCircuits,
  readIsolationView,
  type CarrierCircuitState,
  type CarrierCircuitsPage,
  type IsolationPageSize,
  type IsolationView,
} from './carrier-isolation-api';

function currentSearch(): string {
  return typeof window === 'undefined' ? '' : window.location.search;
}

const countFmt = new Intl.NumberFormat('vi-VN');

function stateBadgeClass(state: CarrierCircuitState): string {
  if (state === 'OPEN') {
    return 'inline-flex items-center rounded-full border border-(--status-risk-border) bg-(--status-risk-bg) px-2.5 py-0.5 text-xs font-semibold text-(--status-risk-text)';
  }
  if (state === 'HALF_OPEN') {
    return 'inline-flex items-center rounded-full border border-(--status-warn-border) bg-(--status-warn-bg) px-2.5 py-0.5 text-xs font-semibold text-(--status-warn-text)';
  }
  return 'inline-flex items-center rounded-full border border-(--status-ok-border) bg-(--status-ok-bg) px-2.5 py-0.5 text-xs font-semibold text-(--status-ok-text)';
}

function CircuitsView({
  data,
  onPrev,
  onNext,
}: {
  data: CarrierCircuitsPage;
  onPrev: () => void;
  onNext: () => void;
}) {
  const openCount = data.items.filter((a) => a.state === 'OPEN').length;
  const halfOpenCount = data.items.filter((a) => a.state === 'HALF_OPEN').length;
  const closedCount = data.items.filter((a) => a.state === 'CLOSED').length;
  const hasPrev = data.page > 1;
  const hasNext = data.items.length === data.pageSize;

  if (data.items.length === 0) {
    return (
      <section
        role="status"
        data-testid="isolation-empty"
        className="modern-card space-y-3 p-6 text-center"
      >
        <ShieldCheck aria-hidden="true" className="mx-auto h-8 w-8 text-(--status-ok-text)" />
        <h2 className="font-semibold">Chưa có tài khoản hãng nào trong phạm vi của bạn</h2>
        <p className="text-sm text-(--text-secondary)">
          Khi cửa hàng kết nối tài khoản hãng vận chuyển, trạng thái cô lập lỗi từng tài khoản sẽ
          hiển thị tại đây.
        </p>
        <Link href="/settings/carriers" className="btn-secondary">
          Mở danh sách tài khoản hãng
        </Link>
      </section>
    );
  }

  return (
    <div className="space-y-6">
      <section aria-labelledby="isolation-summary-heading" className="space-y-3">
        <h2 id="isolation-summary-heading" className="font-semibold">
          Tóm tắt mạch cô lập (Trang {data.page})
        </h2>
        <dl className="grid gap-3 min-[360px]:grid-cols-2 lg:grid-cols-4">
          <div className="modern-card min-w-0 space-y-1 p-4">
            <dt className="text-xs text-(--text-secondary)">Tổng tài khoản hiển thị</dt>
            <dd data-testid="isolation-total" className="text-xl font-bold tabular-nums">
              {countFmt.format(data.items.length)}
            </dd>
          </div>
          <div className="modern-card min-w-0 space-y-1 p-4">
            <dt className="text-xs text-(--text-secondary)">Đang hoạt động bình thường</dt>
            <dd
              data-testid="isolation-closed"
              className="text-xl font-bold tabular-nums text-(--status-ok-text)"
            >
              {countFmt.format(closedCount)}
            </dd>
          </div>
          <div className="modern-card min-w-0 space-y-1 p-4">
            <dt className="text-xs text-(--text-secondary)">Đang thăm dò hồi phục</dt>
            <dd
              data-testid="isolation-half-open"
              className="text-xl font-bold tabular-nums text-(--status-warn-text)"
            >
              {countFmt.format(halfOpenCount)}
            </dd>
          </div>
          <div className="modern-card min-w-0 space-y-1 p-4">
            <dt className="text-xs text-(--text-secondary)">Đang ngắt mạch tạm thời</dt>
            <dd
              data-testid="isolation-open"
              className="text-xl font-bold tabular-nums text-(--status-risk-text)"
            >
              {countFmt.format(openCount)}
            </dd>
          </div>
        </dl>
      </section>

      <section aria-labelledby="isolation-accounts-heading" className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="isolation-accounts-heading" className="font-semibold">
            Trạng thái cô lập theo tài khoản hãng
          </h2>
          <p className="text-xs text-(--text-secondary)">
            Lỗi của một tài khoản hoặc nghiệp vụ được cô lập riêng, không chặn các tài khoản khác.
          </p>
        </div>

        <div className="space-y-3">
          {data.items.map((account) => (
            <article
              key={account.carrier_account_id}
              data-testid={`isolation-account-${account.carrier_account_id}`}
              className="modern-card space-y-3 p-4 sm:p-5"
            >
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2">
                  <Activity aria-hidden="true" className="h-4 w-4 text-(--text-secondary)" />
                  <h3 className="font-semibold">{account.carrier_code}</h3>
                  <code className="font-mono text-xs text-(--text-secondary)">
                    {account.carrier_account_id}
                  </code>
                </div>
                <span className={stateBadgeClass(account.state)}>
                  {CIRCUIT_STATE_LABELS[account.state]}
                </span>
              </div>

              {account.circuits.length === 0 ? (
                <p className="text-sm text-(--text-secondary)">
                  Mọi nghiệp vụ đều đang ở trạng thái bình thường và không có kết nối bị chặn.
                </p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-max text-sm">
                    <thead className="text-(--text-secondary)">
                      <tr>
                        <th scope="col" className="pb-2 pr-3 text-left">
                          Nghiệp vụ
                        </th>
                        <th scope="col" className="pb-2 px-2 text-left">
                          Trạng thái mạch
                        </th>
                        <th scope="col" className="pb-2 px-2 text-right">
                          Lỗi liên tiếp
                        </th>
                        <th scope="col" className="pb-2 px-2 text-right">
                          Đang gọi
                        </th>
                        <th scope="col" className="pb-2 pl-2 text-right">
                          Thử lại sau
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {account.circuits.map((circuit) => (
                        <tr key={circuit.capability} className="border-t border-(--border-subtle)">
                          <th scope="row" className="py-2 pr-3 text-left font-mono text-xs">
                            {circuit.capability}
                          </th>
                          <td className="py-2 px-2">
                            <span className={stateBadgeClass(circuit.state)}>
                              {CIRCUIT_STATE_LABELS[circuit.state]}
                            </span>
                          </td>
                          <td className="py-2 px-2 text-right tabular-nums">
                            {countFmt.format(circuit.consecutive_failures)}
                          </td>
                          <td className="py-2 px-2 text-right tabular-nums">
                            {countFmt.format(circuit.in_flight)}
                          </td>
                          <td className="py-2 pl-2 text-right tabular-nums text-(--text-secondary)">
                            {circuit.retry_after_seconds === null
                              ? '—'
                              : `${countFmt.format(circuit.retry_after_seconds)} giây`}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </article>
          ))}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <span className="text-xs text-(--text-secondary) tabular-nums">Trang {data.page}</span>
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
    </div>
  );
}

export function CarrierIsolationPanel({
  token,
  onSessionInvalid,
}: {
  token: string;
  onSessionInvalid: SessionInvalid;
}) {
  const [view, setView] = useState<IsolationView>(() => readIsolationView(currentSearch()));
  const { page, pageSize } = view;
  const [attempt, setAttempt] = useState(0);
  const query = useMemo(() => ({ page, pageSize, attempt }), [page, pageSize, attempt]);

  useEffect(() => {
    // Back and Forward restore the page and page size that were in the address.
    const restore = () => setView(readIsolationView(window.location.search));
    window.addEventListener('popstate', restore);
    return () => window.removeEventListener('popstate', restore);
  }, []);

  const go = (next: IsolationView) => {
    setView(next);
    const url = new URL(window.location.href);
    url.search = isolationViewParams(next, url.search).toString();
    if (url.href !== window.location.href) window.history.pushState(null, '', url);
  };

  const { loading, data, failure } = useSessionRequest(
    token,
    query,
    loadCarrierCircuits,
    onSessionInvalid
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <Link href="/settings/carriers" className="text-(--text-secondary) underline">
            Tài khoản hãng
          </Link>
          <Link
            href="/settings/carriers/capabilities"
            className="text-(--text-secondary) underline"
          >
            Năng lực hãng
          </Link>
          <label htmlFor="isolation-page-size" className="text-(--text-secondary)">
            Mỗi trang
          </label>
          <select
            id="isolation-page-size"
            value={pageSize}
            disabled={loading}
            onChange={(event) =>
              go({ page: 1, pageSize: Number(event.target.value) as IsolationPageSize })
            }
            className="rounded-lg border border-(--border-subtle) px-2.5 py-1.5 text-sm tabular-nums"
          >
            {ISOLATION_PAGE_SIZES.map((size) => (
              <option key={size} value={size}>
                {size} tài khoản
              </option>
            ))}
          </select>
          {pageSize !== DEFAULT_ISOLATION_PAGE_SIZE && (
            <button
              type="button"
              className="text-(--text-secondary) underline"
              disabled={loading}
              onClick={() => go({ page: 1, pageSize: DEFAULT_ISOLATION_PAGE_SIZE })}
            >
              Xóa bộ lọc
            </button>
          )}
        </div>

        <button
          type="button"
          className="btn-secondary"
          disabled={loading}
          onClick={() => setAttempt((current) => current + 1)}
        >
          <RefreshCw aria-hidden="true" className="mr-1.5 inline h-4 w-4" />
          Làm mới trạng thái
        </button>
      </div>

      {loading && <LoadingPanel label="Đang tải trạng thái cô lập lỗi hãng vận chuyển…" />}
      {!loading && data && (
        <CircuitsView
          data={data}
          onPrev={() => go({ page: Math.max(1, page - 1), pageSize })}
          onNext={() => go({ page: page + 1, pageSize })}
        />
      )}
      {!loading && !data && failure && failure.error.kind === 'forbidden' && (
        <ForbiddenPanel
          message="Vai trò của bạn chưa được cấp quyền xem trạng thái cô lập lỗi tài khoản hãng."
          correlationId={failure.correlationId}
          links={[{ href: '/', label: 'Về bảng điều khiển' }]}
        />
      )}
      {!loading && !data && failure && failure.error.kind !== 'forbidden' && (
        <ErrorPanel
          title="Chưa tải được trạng thái cô lập lỗi hãng"
          error={{
            message: 'Hãy thử tải lại trạng thái mạch cô lập.',
            correlationId: failure.correlationId,
          }}
          onRetry={() => setAttempt((current) => current + 1)}
        />
      )}
    </div>
  );
}
