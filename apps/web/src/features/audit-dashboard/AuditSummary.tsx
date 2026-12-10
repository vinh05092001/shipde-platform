'use client';

import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { Banknote, CircleCheck, ClipboardCheck, Landmark, Search } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import type { AuditDashboard } from '@shipde/contracts';
import { CorrelationId, LoadingPanel } from '@/components/notifications/StatePanels';
import { EmptyState } from '@/components/ui/EmptyState';
import { FilterBar } from '@/components/ui/FilterBar';
import { SectionCard } from '@/components/ui/SectionCard';
import { StatCard, type StatCardTone } from '@/components/ui/StatCard';
import { StatusBadge, shipmentStatusTone } from '@/components/ui/StatusBadge';
import { formatVnd } from '@/features/audit-findings/labels';
import { CARRIERS } from '@/features/cod-ledger/cod-ledger-api';
import { CARRIER_LABEL } from '@/features/cod-ledger/labels';
import type { SessionInvalid } from '@/features/cod-ledger/SessionScreen';
import { useSessionRequest } from '@/features/cod-ledger/useSessionRequest';
import { SHIPMENT_STATUS_LABEL } from '@/features/exceptions/labels';
import { AuditDrillDown } from './AuditDrillDown';
import {
  loadSummary,
  MONEY_LABELS,
  MONEY_LEVELS,
  readSummaryFilters,
  summaryFilterParams,
  type SummaryFilters,
} from './summary-api';

const UNFILTERED: SummaryFilters = { from: '', to: '', carrier: '' };

const FINDING_LABEL = {
  D1_WEIGHT: 'Lệch khối lượng',
  D2_FREIGHT: 'Lệch cước phí',
  D3_SURCHARGE: 'Lệch phụ phí',
  D4_DUPLICATE: 'Dòng bảng kê trùng',
  D5_COD_MISMATCH: 'Lệch tiền thu hộ',
  D6_OVERDUE_COD: 'Quá hạn chuyển tiền thu hộ',
  D7_MISSING: 'Thiếu dòng bảng kê',
} satisfies Record<AuditDashboard['findings'][number]['type'], string>;

const number = new Intl.NumberFormat('vi-VN');
const formatCount = (count: number) => number.format(count);

function Quality({ data }: { data: AuditDashboard['data_quality'] }) {
  const rows = data?.statement_rows;
  const lines = data?.import_lines;
  return (
    <SectionCard title="Chất lượng dữ liệu" icon={ClipboardCheck}>
      {rows && lines ? (
        <div className="grid gap-4 sm:grid-cols-2">
          <CountList
            title="Dòng bảng kê"
            pairs={[
              ['Khớp chính xác', rows.matched_exact],
              ['Khớp gần đúng', rows.matched_fuzzy],
              ['Chưa khớp', rows.unmatched],
              ['Có nhiều kết quả khớp', rows.ambiguous],
            ]}
          />
          <CountList
            title="Dòng nhập từ tất cả phiên bản"
            pairs={[
              ['Hợp lệ', lines.valid],
              ['Cảnh báo', lines.warning],
              ['Lỗi', lines.error],
            ]}
          />
        </div>
      ) : (
        <EmptyState
          variant="plain"
          kind="forbidden"
          title="Dữ liệu bảng kê giới hạn"
          description="Chỉ hiển thị dữ liệu bảng kê khi bạn có quyền trên toàn cửa hàng."
        />
      )}
    </SectionCard>
  );
}

function CountList({ title, pairs }: { title: string; pairs: [string, number][] }) {
  return (
    <div>
      <h3 className="mb-2 text-sm font-semibold">{title}</h3>
      <dl className="space-y-2 text-sm">
        {pairs.map(([label, count]) => (
          <div key={label} className="flex items-baseline justify-between gap-3">
            <dt className="text-(--text-secondary)">{label}</dt>
            <dd className="shrink-0 font-semibold tabular-nums">{formatCount(count)}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

const MONEY_TONE: Record<(typeof MONEY_LEVELS)[number], StatCardTone> = {
  suspected: 'warn',
  verified: 'info',
  carrier_accepted: 'brand',
  bank_received: 'ok',
};
const MONEY_ICONS = {
  suspected: Search,
  verified: CircleCheck,
  carrier_accepted: Banknote,
  bank_received: Landmark,
};

function CountTable({
  title,
  firstColumn,
  columns,
  rows,
}: {
  title: string;
  firstColumn: string;
  columns: string[];
  rows: { key: string; label: string; status?: string; values: number[] }[];
}) {
  return (
    <SectionCard title={title} className="min-w-0">
      <table aria-label={title} role="table" className="block w-full text-sm sm:table">
        <thead role="rowgroup" className="sr-only sm:not-sr-only sm:table-header-group">
          <tr role="row">
            <th role="columnheader" scope="col" className="pb-2 text-left">
              {firstColumn}
            </th>
            {columns.map((label) => (
              <th key={label} role="columnheader" scope="col" className="pb-2 pl-2 text-right">
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody role="rowgroup" className="grid gap-2 sm:table-row-group">
          {rows.map(({ key, label, status, values }) => (
            <tr
              key={key}
              role="row"
              className="grid min-w-0 gap-1 rounded-lg border border-(--border-subtle) p-3 sm:table-row sm:rounded-none sm:border-x-0 sm:border-b-0 sm:p-0"
            >
              <th
                role="rowheader"
                scope="row"
                className="min-w-0 text-left font-normal sm:py-2 sm:pr-2"
              >
                <span className="line-clamp-2" title={label}>
                  {status ? (
                    <StatusBadge label={label} status={status} tone={shipmentStatusTone(status)} />
                  ) : (
                    label
                  )}
                </span>
              </th>
              {values.map((count, index) => (
                <td
                  key={columns[index]}
                  role="cell"
                  className="flex justify-between gap-2 text-right tabular-nums sm:table-cell sm:py-2 sm:pl-2"
                >
                  <span aria-hidden="true" className="text-(--text-secondary) sm:hidden">
                    {columns[index]}
                  </span>
                  <span title={formatCount(count)} className="line-clamp-2">
                    {formatCount(count)}
                  </span>
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </SectionCard>
  );
}

function Figures({ data }: { data: AuditDashboard }) {
  return (
    <>
      <section aria-labelledby="evidence-heading" className="space-y-3">
        <h2 id="evidence-heading" className="console-card-title">
          Tiền theo mức chứng cứ
        </h2>
        <p className="text-sm text-(--text-secondary)">
          Theo dõi từng mức riêng vì một khoản có thể xuất hiện ở nhiều mức.
        </p>
        <div className="grid min-w-0 gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {MONEY_LEVELS.map((level) => {
            const { count, amount_vnd } = data.money_levels[level];
            const unit =
              level === 'suspected' || level === 'verified' ? 'sai lệch' : 'yêu cầu bồi hoàn';
            const value = formatVnd(amount_vnd);
            return (
              <StatCard
                key={level}
                label={MONEY_LABELS[level]}
                value={<span className="block text-right tabular-nums">{value}</span>}
                valueText={value}
                tone={amount_vnd === 0 ? 'neutral' : MONEY_TONE[level]}
                icon={MONEY_ICONS[level]}
                hint={`${formatCount(count)} ${unit}`}
              />
            );
          })}
        </div>
      </section>
      <Quality data={data.data_quality} />
      <div className="grid min-w-0 gap-4 xl:grid-cols-2">
        <CountTable
          title="Trạng thái vận đơn"
          firstColumn="Trạng thái"
          columns={['Số vận đơn']}
          rows={data.shipment_statuses.map(({ status, count }) => ({
            key: status,
            status,
            label: SHIPMENT_STATUS_LABEL[status],
            values: [count],
          }))}
        />
        <CountTable
          title="Sai lệch theo loại"
          firstColumn="Loại sai lệch"
          columns={['Đang mở', 'Đã đóng']}
          rows={data.findings.map(({ type, open_count, closed_count }) => ({
            key: type,
            label: FINDING_LABEL[type],
            values: [open_count, closed_count],
          }))}
        />
      </div>
    </>
  );
}

export function AuditSummary({
  token,
  onSessionInvalid,
}: {
  token: string;
  onSessionInvalid: SessionInvalid;
}) {
  const searchParams = useSearchParams();
  const [filters, setFilters] = useState(() => readSummaryFilters(searchParams?.toString() ?? ''));
  const [draft, setDraft] = useState(filters);
  const [showFindings, setShowFindings] = useState(false);
  const acceptedFilters = useRef(filters);
  const pendingHistory = useRef<SummaryFilters | null>(null);
  const { loading, data, failure } = useSessionRequest(
    token,
    filters,
    loadSummary,
    onSessionInvalid
  );

  useEffect(() => {
    const restore = () => {
      const next = readSummaryFilters(window.location.search);
      pendingHistory.current = null;
      setDraft(next);
      setFilters(next);
    };
    window.addEventListener('popstate', restore);
    return () => window.removeEventListener('popstate', restore);
  }, []);

  useEffect(() => {
    if (!data) return;
    acceptedFilters.current = filters;
    // Keep rejected filters editable locally. Only a successful submission becomes history.
    if (pendingHistory.current !== filters) return;
    pendingHistory.current = null;
    const url = new URL(window.location.href);
    url.search = summaryFilterParams(filters, url.search).toString();
    if (url.href !== window.location.href) window.history.pushState(null, '', url);
  }, [data, filters]);

  const apply = (next: SummaryFilters) => {
    pendingHistory.current = next;
    setFilters(next);
  };
  const retry = () => {
    const next = { ...filters };
    // Retry a pending submission without adding history for a restored browser entry.
    if (pendingHistory.current === filters) pendingHistory.current = next;
    setFilters(next);
  };
  if (failure?.error.kind === 'forbidden') {
    return (
      <SectionCard testId="state-forbidden">
        <EmptyState
          variant="plain"
          kind="forbidden"
          title="Bạn không có quyền xem nội dung này (403)"
          description="Vai trò của bạn chưa được cấp quyền xem bảng kiểm tra đối soát."
          action={
            <Link href="/" className="btn-secondary">
              Về bảng điều khiển
            </Link>
          }
        />
        <CorrelationId disclosure value={failure.correlationId} />
      </SectionCard>
    );
  }
  const canReset = Boolean(
    draft.from || draft.to || draft.carrier || filters.from || filters.to || filters.carrier
  );
  return (
    <>
      <SectionCard>
        <p id="audit-filter-help" className="mb-3 text-sm text-(--text-secondary)">
          Chọn khoảng ngày theo giờ Việt Nam. Để trống cả hai ngày để xem toàn bộ thời gian.
        </p>
        <FilterBar
          label="Lọc số liệu đối soát"
          idPrefix="audit-summary-filters"
          fields={[]}
          onChange={() => {}}
          onClear={() => {}}
          showClear={false}
          onSubmit={() => {
            if (!loading) apply({ ...draft });
          }}
        >
          <label className="flex min-w-0 flex-col gap-1 text-sm font-medium">
            Từ ngày
            <input
              type="date"
              aria-describedby="audit-filter-help"
              className="modern-input w-full"
              value={draft.from}
              onChange={(event) => setDraft({ ...draft, from: event.target.value })}
            />
          </label>
          <label className="flex min-w-0 flex-col gap-1 text-sm font-medium">
            Đến ngày
            <input
              type="date"
              aria-describedby="audit-filter-help"
              className="modern-input w-full"
              value={draft.to}
              onChange={(event) => setDraft({ ...draft, to: event.target.value })}
            />
          </label>
          <label className="flex min-w-0 flex-col gap-1 text-sm font-medium">
            Hãng vận chuyển
            <select
              className="modern-input"
              value={draft.carrier}
              onChange={(event) => {
                // A carrier choice uses the accepted period and keeps unsubmitted dates editable.
                const carrier = event.target.value as SummaryFilters['carrier'];
                setDraft((current) => ({ ...current, carrier }));
                apply({ ...acceptedFilters.current, carrier });
              }}
            >
              <option value="">Tất cả hãng</option>
              {CARRIERS.map((code) => (
                <option key={code} value={code}>
                  {CARRIER_LABEL[code]}
                </option>
              ))}
            </select>
          </label>
          <button type="submit" className="btn-primary" disabled={loading}>
            Áp dụng bộ lọc
          </button>
          <button
            type="button"
            className="btn-secondary"
            disabled={!canReset}
            onClick={() => {
              setDraft(UNFILTERED);
              if (filters.from || filters.to || filters.carrier) apply({ ...UNFILTERED });
            }}
          >
            Xóa bộ lọc
          </button>
        </FilterBar>
      </SectionCard>
      {loading && <LoadingPanel label="Đang tải số liệu kiểm tra đối soát…" />}
      {data && (
        <>
          <div className="flex justify-end">
            <button
              type="button"
              className="btn-secondary"
              aria-expanded={showFindings}
              onClick={() => setShowFindings(!showFindings)}
            >
              {showFindings ? 'Ẩn danh sách sai lệch' : 'Xem danh sách sai lệch'}
            </button>
          </div>
          {showFindings && (
            <AuditDrillDown token={token} filters={filters} onSessionInvalid={onSessionInvalid} />
          )}
          <Figures data={data} />
        </>
      )}
      {failure?.error.kind === 'validation' ? (
        <SectionCard>
          <EmptyState
            variant="plain"
            kind="error"
            title="Không áp dụng được bộ lọc"
            description="Ngày bắt đầu phải không sau ngày kết thúc hoặc hôm nay. Mỗi lần xem tối đa 92 ngày."
          />
          <CorrelationId disclosure value={failure.correlationId} />
        </SectionCard>
      ) : failure ? (
        <SectionCard testId="state-error">
          <EmptyState
            variant="plain"
            kind="error"
            title="Chưa tải được số liệu kiểm tra đối soát"
            description="Hãy thử tải lại số liệu."
            action={
              <button type="button" className="btn-secondary" onClick={retry}>
                Thử lại
              </button>
            }
          />
          <CorrelationId disclosure value={failure.correlationId} />
        </SectionCard>
      ) : null}
    </>
  );
}
