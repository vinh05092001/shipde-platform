'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import {
  BookOpen,
  Check,
  CheckCheck,
  CircleDashed,
  ClipboardList,
  Clock3,
  FileCheck2,
  Files,
  LockKeyhole,
  Truck,
} from 'lucide-react';
import type { CodDashboard } from '@shipde/contracts';
import { EmptyState } from '@/components/ui/EmptyState';
import { Money } from '@/components/ui/OperationalComponents';
import { SectionCard } from '@/components/ui/SectionCard';
import { StatusBadge } from '@/components/ui/StatusBadge';
import { CARRIER_LABEL, STATE_BADGE } from '@/features/cod-ledger/labels';
import { ledgerHref } from './cod-dashboard-api';
import { BankEvidence, SignedDifference, viDay } from './CodDashboardFigures';

type Carrier = CodDashboard['carriers'][number]['carrier_code'];
const statementStatuses = {
  DRAFT: { label: 'Bản nháp', tone: 'neutral', icon: CircleDashed },
  RECONCILED: { label: 'Đã đối soát', tone: 'ok', icon: CheckCheck },
  CLOSED: { label: 'Đã đóng', tone: 'neutral', icon: LockKeyhole },
} as const;
function statementBadge(code: string) {
  return Object.hasOwn(statementStatuses, code)
    ? statementStatuses[code as keyof typeof statementStatuses]
    : null;
}

function CarrierChip({ code }: { code: Carrier }) {
  return (
    <span className="inline-flex items-center gap-1 whitespace-nowrap rounded-full bg-(--bg-subtle) px-2 py-1 text-meta font-medium">
      <Truck size={14} aria-hidden="true" />
      {CARRIER_LABEL[code]}
    </span>
  );
}

function LedgerLink({ code }: { code: Carrier }) {
  const label = `Xem sổ COD của ${CARRIER_LABEL[code]} cho mọi ngày giao`;
  return (
    <Link
      href={ledgerHref(code)}
      aria-label={label}
      title={label}
      className="btn-secondary inline-flex size-9 items-center justify-center p-0!"
    >
      <BookOpen aria-hidden="true" size={16} />
    </Link>
  );
}

type Column = { label: string; numeric?: boolean };
const stateColumns: Column[] = [
  { label: 'Trạng thái' },
  { label: 'Vận đơn', numeric: true },
  { label: 'COD dự kiến', numeric: true },
];
const carrierColumns: Column[] = [
  { label: 'Hãng' },
  { label: 'COD dự kiến', numeric: true },
  { label: 'Chênh lệch', numeric: true },
  { label: 'Sổ COD' },
];
const batchColumns: Column[] = [
  { label: 'Hãng' },
  { label: 'Kỳ bảng kê' },
  { label: 'Trạng thái' },
  { label: 'Vận đơn', numeric: true },
  { label: 'COD hãng báo', numeric: true },
  { label: 'Ngân hàng', numeric: true },
  { label: 'Sổ COD' },
];

function SummaryTable({
  label,
  columns,
  children,
}: {
  label: string;
  columns: Column[];
  children: React.ReactNode;
}) {
  return (
    <table aria-label={label} className="modern-table max-lg:block">
      <thead className="max-lg:sr-only">
        <tr>
          {columns.map(({ label, numeric }) => (
            <th scope="col" key={label} className={numeric ? 'text-right' : undefined}>
              {label}
            </th>
          ))}
        </tr>
      </thead>
      <tbody className="max-lg:block">{children}</tbody>
    </table>
  );
}
function SummaryRow({
  columns,
  values,
  testId,
}: {
  columns: Column[];
  values: React.ReactNode[];
  testId?: string;
}) {
  return (
    <tr
      data-testid={testId}
      className="max-lg:grid max-lg:gap-1 max-lg:border-b max-lg:border-(--border-subtle) max-lg:p-3"
    >
      {columns.map(({ label, numeric }, index) => (
        <td
          key={label}
          className={`max-lg:flex max-lg:items-center max-lg:justify-between max-lg:gap-2 max-lg:border-0! max-lg:p-1! ${numeric ? 'text-right tabular-nums' : ''}`}
        >
          <span aria-hidden="true" className="text-meta text-(--text-secondary) lg:hidden">
            {label}
          </span>
          {values[index]}
        </td>
      ))}
    </tr>
  );
}

export function CodDashboardTables({
  dashboard,
  chooseDates,
}: {
  dashboard: CodDashboard;
  chooseDates: () => void;
}) {
  const [status, setStatus] = useState<string | null>(null);
  const counts = new Map<string, number>();
  const statusLabel = (code: string) => statementBadge(code)?.label ?? 'Trạng thái khác';
  for (const batch of dashboard.batches) {
    const label = statusLabel(batch.statement_status);
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  const batches = dashboard.batches.filter(
    (b) => status === null || statusLabel(b.statement_status) === status
  );
  const { batch_count, batches: recent } = dashboard;
  const batchHint =
    batch_count > recent.length
      ? `${recent.length} bảng kê gần nhất trong ${batch_count}`
      : `${batch_count} bảng kê trong kỳ giao`;
  return (
    <>
      <div className="grid items-start gap-4 xl:grid-cols-2">
        <SectionCard
          title="Theo trạng thái đối soát"
          description="Số vận đơn và COD dự kiến theo kết quả báo cáo của hãng."
          icon={ClipboardList}
          flush
          testId="states"
        >
          <SummaryTable label="Theo trạng thái đối soát" columns={stateColumns}>
            {dashboard.states.map((s) => {
              const badge = STATE_BADGE[s.state];
              const Icon =
                s.state === 'MATCHED'
                  ? Check
                  : s.state === 'AWAITING_CARRIER_REPORT'
                    ? Clock3
                    : Files;
              return (
                <SummaryRow
                  key={s.state}
                  columns={stateColumns}
                  values={[
                    <span key="badge" className={`${badge.className} whitespace-nowrap`}>
                      <Icon size={12} aria-hidden="true" />
                      {badge.label}
                    </span>,
                    s.shipment_count,
                    <Money key="expected" amount={s.expected_cod_vnd} />,
                  ]}
                />
              );
            })}
          </SummaryTable>
        </SectionCard>
        <SectionCard
          title="Theo hãng vận chuyển"
          description="Mở sổ COD để xem vận đơn của hãng ở mọi kỳ giao."
          icon={Truck}
          flush
          testId="carriers"
        >
          <SummaryTable label="Theo hãng vận chuyển" columns={carrierColumns}>
            {dashboard.carriers.map((c) => (
              <SummaryRow
                key={c.carrier_code}
                testId={`carrier-${c.carrier_code}`}
                columns={carrierColumns}
                values={[
                  <div key="carrier">
                    <CarrierChip code={c.carrier_code} />
                    <p className="whitespace-nowrap text-meta text-(--text-secondary)">
                      {c.shipment_count} vận đơn, {c.awaiting_report_count} chờ báo
                    </p>
                  </div>,
                  <Money key="expected" amount={c.expected_cod_vnd} />,
                  <SignedDifference key="diff" amount={c.difference_vnd} />,
                  <LedgerLink key="ledger" code={c.carrier_code} />,
                ]}
              />
            ))}
          </SummaryTable>
        </SectionCard>
      </div>
      <SectionCard
        title="Bảng kê của hãng"
        description={batchHint}
        icon={FileCheck2}
        flush
        testId="batches"
      >
        {counts.size > 0 && (
          <div
            role="group"
            aria-label="Lọc bảng kê theo trạng thái"
            className="flex flex-wrap gap-2 border-b border-(--border-subtle) p-3"
          >
            {[null, ...counts.keys()].map((label) => (
              <button
                key={label ?? 'all'}
                type="button"
                aria-pressed={status === label}
                onClick={() => setStatus(label)}
                className="btn-secondary aria-pressed:border-(--surface-brand-border)! aria-pressed:bg-(--surface-brand)! aria-pressed:text-(--surface-brand-text)!"
              >
                {label ?? 'Tất cả'}{' '}
                <span className="tabular-nums">
                  {label === null ? recent.length : counts.get(label)}
                </span>
              </button>
            ))}
          </div>
        )}
        {batches.length ? (
          <SummaryTable label="Bảng kê của hãng" columns={batchColumns}>
            {batches.map((b) => {
              const badge = statementBadge(b.statement_status);
              return (
                <SummaryRow
                  key={b.statement_id}
                  testId={`batch-${b.statement_id}`}
                  columns={batchColumns}
                  values={[
                    <CarrierChip key="chip" code={b.carrier_code} />,
                    <span key="period" className="tabular-nums">
                      <span className="whitespace-nowrap">{viDay(b.period_start)}</span> –{' '}
                      <span className="whitespace-nowrap">{viDay(b.period_end)}</span>
                    </span>,
                    badge ? (
                      <StatusBadge key="status" {...badge} />
                    ) : (
                      <div key="status">
                        Trạng thái khác
                        {/^[A-Z][A-Z0-9_]{0,39}$/.test(b.statement_status) && (
                          <small
                            className="block max-w-36 truncate font-mono text-(--text-secondary)"
                            title={b.statement_status}
                          >
                            {b.statement_status}
                          </small>
                        )}
                      </div>
                    ),
                    b.shipment_count,
                    <Money key="reported" amount={b.carrier_reported_cod_vnd} />,
                    <BankEvidence
                      compact
                      key="bank"
                      amount={b.bank_received_vnd}
                      received={b.bank_received_count}
                      total={b.shipment_count}
                    />,
                    <LedgerLink key="ledger" code={b.carrier_code} />,
                  ]}
                />
              );
            })}
          </SummaryTable>
        ) : (
          <EmptyState
            variant="plain"
            title="Chưa có bảng kê"
            description="Chưa có bảng kê khớp với vận đơn đã giao trong kỳ này."
            icon={Files}
            action={
              <button type="button" className="btn-secondary" onClick={chooseDates}>
                Chọn khoảng ngày
              </button>
            }
          />
        )}
      </SectionCard>
    </>
  );
}
