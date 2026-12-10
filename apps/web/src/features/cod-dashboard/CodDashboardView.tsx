'use client';

import React, { useCallback, useRef, useState } from 'react';
import Link from 'next/link';
import { AlertTriangle, CalendarDays, LockKeyhole, SlidersHorizontal } from 'lucide-react';
import { EmptyState } from '@/components/ui/EmptyState';
import { FilterBar, type FilterField } from '@/components/ui/FilterBar';
import { SectionCard } from '@/components/ui/SectionCard';
import { CorrelationId, LoadingPanel } from '@/components/notifications/StatePanels';
import { CARRIERS, type CarrierFilter } from '@/features/cod-ledger/cod-ledger-api';
import { CARRIER_LABEL } from '@/features/cod-ledger/labels';
import type { LedgerSession } from '@/features/cod-ledger/session-end';
import { CodDashboardFigures, viDay } from './CodDashboardFigures';
import { CodDashboardTables } from './CodDashboardTables';
import { useCodDashboard } from './useCodDashboard';

type Draft = { from: string | null; to: string | null };
const UNTOUCHED: Draft = { from: null, to: null };

export function CodDashboardView({
  token,
  onSessionInvalid,
}: {
  token: string;
  onSessionInvalid: (session: LedgerSession, correlationId: string | null) => void;
}) {
  const fromInput = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState<Draft>(UNTOUCHED);
  const clearDraft = useCallback(() => setDraft(UNTOUCHED), []);
  const { query, apply, reset, retry, loading, data, failure } = useCodDashboard(
    token,
    onSessionInvalid,
    clearDraft
  );
  const dashboard = data?.dashboard;
  const error = failure?.error;
  const reference = <CorrelationId value={failure?.correlationId ?? null} disclosure />;
  const resetWindow = () => {
    clearDraft();
    reset();
  };
  const chooseDates = () => fromInput.current?.focus();
  const hasQuery = Boolean(query.from || query.to || query.carrier);
  const from = draft.from ?? dashboard?.from ?? query.from;
  const to = draft.to ?? dashboard?.to ?? query.to;

  if (error?.kind === 'forbidden')
    return (
      <EmptyState
        icon={LockKeyhole}
        testId="state-forbidden"
        title="Bạn chưa có quyền xem đối soát COD"
        description="Vai trò của bạn chưa được cấp quyền xem và kiểm tra đối soát COD."
        action={
          <Link href="/" className="btn-secondary">
            Về bảng điều khiển
          </Link>
        }
      >
        {reference}
      </EmptyState>
    );

  const dateField = (id: keyof Draft, label: string, value: string): FilterField => ({
    id,
    label,
    value,
    kind: 'date',
    appliedValue: viDay(query[id]),
    renderControl: (inputId) => (
      <div className="relative">
        <input
          type="date"
          lang="vi"
          id={inputId}
          ref={id === 'from' ? fromInput : undefined}
          className="peer modern-input h-10 w-full px-3"
          value={value}
          onChange={(event) => setDraft({ ...draft, [id]: event.target.value })}
        />
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-1 left-1 right-9 flex items-center bg-(--bg-card) pl-2 tabular-nums peer-focus:hidden"
        >
          {value ? viDay(value) : 'Ngày/tháng/năm'}
        </span>
      </div>
    ),
  });

  return (
    <div className="grid min-w-0 content-start gap-4">
      <SectionCard
        title="Kỳ giao hàng"
        icon={SlidersHorizontal}
        description={
          dashboard ? (
            <span data-testid="window">
              Vận đơn đã giao từ {viDay(dashboard.from)} đến {viDay(dashboard.to)} (giờ Việt Nam)
              {dashboard.carrier_code && `, hãng ${CARRIER_LABEL[dashboard.carrier_code]}`}.
            </span>
          ) : (
            'Chọn ngày giao theo giờ Việt Nam.'
          )
        }
      >
        <FilterBar
          idPrefix="cod-window"
          label="Khoảng ngày giao và hãng"
          fields={[
            dateField('from', 'Giao từ ngày', from),
            dateField('to', 'Đến ngày', to),
            {
              id: 'carrier',
              label: 'Hãng vận chuyển',
              kind: 'select',
              value: query.carrier,
              allLabel: 'Tất cả hãng',
              options: CARRIERS.map((value) => ({ value, label: CARRIER_LABEL[value] })),
            },
          ]}
          onChange={(id, value) => {
            if (id === 'carrier') apply({ ...query, carrier: value as CarrierFilter });
            else if (id === 'from' || id === 'to') {
              setDraft({ ...draft, [id]: null });
              apply({ ...query, [id]: '' });
            }
          }}
          onSubmit={() => {
            if (!loading) apply({ from, to, carrier: query.carrier });
          }}
          showClear={hasQuery || draft.from !== null || draft.to !== null}
          onClear={resetWindow}
          trailing={
            <button type="submit" className="btn-primary" disabled={loading}>
              Xem số liệu
            </button>
          }
        />
      </SectionCard>
      {loading ? (
        <LoadingPanel label="Đang tải bảng điều khiển COD" />
      ) : error?.kind === 'validation' ? (
        <EmptyState
          testId="state-validation"
          icon={AlertTriangle}
          title="Không áp dụng được khoảng ngày"
          description="Chọn kỳ tối đa 92 ngày, với ngày bắt đầu không sau hôm nay hay ngày kết thúc."
          action={
            <button type="button" className="btn-secondary" onClick={resetWindow}>
              Dùng khoảng mặc định
            </button>
          }
        >
          {reference}
        </EmptyState>
      ) : error || !dashboard ? (
        <EmptyState
          testId="state-error"
          icon={AlertTriangle}
          title="Chưa tải được bảng điều khiển COD"
          description="Vui lòng thử lại để xem số liệu trong kỳ giao đã chọn."
          action={
            <button type="button" className="btn-secondary" onClick={retry}>
              Thử lại
            </button>
          }
        >
          {reference}
        </EmptyState>
      ) : (
        <>
          <CodDashboardFigures dashboard={dashboard} />
          {dashboard.totals.shipment_count ? (
            <CodDashboardTables dashboard={dashboard} chooseDates={chooseDates} />
          ) : (
            <EmptyState
              icon={CalendarDays}
              testId="state-empty"
              title="Không có đơn COD đã giao trong kỳ"
              description="Hãy chọn khoảng ngày khác hoặc bỏ lọc hãng."
              action={
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={hasQuery ? resetWindow : chooseDates}
                >
                  {hasQuery ? 'Dùng khoảng mặc định' : 'Chọn khoảng ngày'}
                </button>
              }
            />
          )}
        </>
      )}
    </div>
  );
}
