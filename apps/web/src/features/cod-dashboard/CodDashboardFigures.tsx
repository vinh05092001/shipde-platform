'use client';

import React from 'react';
import {
  ArrowDownUp,
  ArrowRight,
  Banknote,
  Clock3,
  Landmark,
  Route,
  Truck,
  Wallet,
} from 'lucide-react';
import type { CodDashboard } from '@shipde/contracts';
import { Money } from '@/components/ui/OperationalComponents';
import { SectionCard } from '@/components/ui/SectionCard';
import { StatCard } from '@/components/ui/StatCard';

export const viDay = (day: string) => day.split('-').reverse().join('/');

export function BankEvidence({
  amount,
  received,
  total,
  compact = false,
}: {
  amount: number | null;
  received: number;
  total: number;
  compact?: boolean;
}) {
  if (amount === null)
    return <span className="text-meta text-(--text-secondary)">Chưa có chứng từ ngân hàng</span>;
  const status = received === total ? 'Đã đối chiếu đủ' : 'Đã đối chiếu một phần';
  const detail = `${status} (${received}/${total} vận đơn)`;
  return (
    <div>
      <Money amount={amount} />
      <p className="text-meta text-(--text-secondary)" title={compact ? detail : undefined}>
        {compact ? `${received}/${total} vận đơn` : detail}
      </p>
    </div>
  );
}

export function SignedDifference({ amount }: { amount: number }) {
  return (
    <Money
      amount={amount}
      showSign
      className={amount < 0 ? 'text-(--status-risk-text)!' : undefined}
    />
  );
}

export function CodDashboardFigures({ dashboard }: { dashboard: CodDashboard }) {
  const t = dashboard.totals;
  return (
    <>
      <div
        className="grid grid-cols-2 gap-3 xl:grid-cols-4 [&_.stat-card]:before:inset-y-0! [&_.stat-card]:before:right-auto! [&_.stat-card]:before:h-full! [&_.stat-card]:before:w-1 [&_.console-kpi]:wrap-anywhere"
        data-testid="totals"
      >
        <StatCard
          label="COD dự kiến"
          value={<Money amount={t.expected_cod_vnd} />}
          hint={`${t.shipment_count} vận đơn đã giao`}
          tone={t.expected_cod_vnd ? 'brand' : 'neutral'}
          icon={Wallet}
        />
        <StatCard
          label="COD hãng báo"
          value={<Money amount={t.carrier_reported_cod_vnd} />}
          hint="Vận đơn có đúng một bảng kê"
          tone={t.carrier_reported_cod_vnd ? 'info' : 'neutral'}
          icon={Truck}
        />
        <StatCard
          label="Chênh lệch hãng báo"
          value={<SignedDifference amount={t.difference_vnd} />}
          hint="So với COD dự kiến của đơn đã báo"
          tone={t.difference_vnd < 0 ? 'risk' : t.difference_vnd > 0 ? 'warn' : 'neutral'}
          icon={ArrowDownUp}
        />
        <StatCard
          label="Chờ hãng báo"
          value={`${t.awaiting_report_count} vận đơn`}
          hint="Chưa có dòng bảng kê khớp"
          tone={t.awaiting_report_count ? 'warn' : 'neutral'}
          icon={Clock3}
        />
      </div>
      <SectionCard
        title="Dòng tiền COD"
        icon={Route}
        description="Tiền về chỉ được ghi nhận khi có chứng từ ngân hàng đã đối chiếu."
      >
        <ol className="grid gap-3 md:grid-cols-3">
          <li className="flex items-center gap-3">
            <Banknote aria-hidden="true" size={18} />
            <div>
              <p className="text-meta">Dự kiến</p>
              <Money amount={t.expected_cod_vnd} />
            </div>
            <ArrowRight
              aria-hidden="true"
              size={16}
              className="ml-auto hidden text-(--text-secondary) md:block"
            />
          </li>
          <li className="flex items-center gap-3">
            <Truck aria-hidden="true" size={18} />
            <div>
              <p className="text-meta">Hãng báo</p>
              <Money amount={t.carrier_reported_cod_vnd} />
            </div>
            <ArrowRight
              aria-hidden="true"
              size={16}
              className="ml-auto hidden text-(--text-secondary) md:block"
            />
          </li>
          <li className="flex items-center gap-3" data-testid="bank">
            <Landmark aria-hidden="true" size={18} />
            <div>
              <p className="text-meta">Tiền về ngân hàng</p>
              <BankEvidence
                amount={dashboard.bank.received_cod_vnd}
                received={dashboard.bank.received_count}
                total={t.shipment_count}
              />
            </div>
          </li>
        </ol>
      </SectionCard>
    </>
  );
}
