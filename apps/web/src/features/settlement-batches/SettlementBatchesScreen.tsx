'use client';

import React, { useCallback, useState } from 'react';
import type { SettlementBatch, SettlementPeriod } from '@shipde/contracts';
import { CorrelationId, LoadingPanel } from '@/components/notifications/StatePanels';
import { EmptyState } from '@/components/ui/EmptyState';
import { FilterBar } from '@/components/ui/FilterBar';
import { SectionCard } from '@/components/ui/SectionCard';
import {
  PAGE_SIZE,
  PERIOD_PAGE_SIZE,
  fetchBatches,
  fetchPeriods,
  fetchWaybills,
} from './batch-api';
import { BatchConclusion } from './BatchConclusion';
import { BatchTable, PeriodTotals } from './BatchTable';
import { WaybillTable, WaybillTotals } from './BatchWaybills';
import { PERIOD_STATUS, formatDate } from './labels';
import { Pager, ReadFailure } from './ReadFailure';
import { useBatchRead } from './useBatchRead';

/** FEAT-BAT-02 B (D11): row actions see their period; period actions can reload the list. */
export type RowActions = (batch: SettlementBatch, period: SettlementPeriod) => React.ReactNode;
export type PeriodActions = (ctx: {
  period: SettlementPeriod;
  reload: () => void;
}) => React.ReactNode;

// The period list has account IDs but no account names. Use a local ordinal to distinguish
// overlapping periods without introducing a requests/permissions dependency or showing IDs.
const periodLabel = (p: SettlementPeriod, accountNumber: number) =>
  `${formatDate(p.period_start)} – ${formatDate(p.period_end)} · Tài khoản hãng ${accountNumber} · ${PERIOD_STATUS[p.status]}`;

/** A3 member waybills of one batch, paged, with the whole-batch totals and both flags. */
function WaybillsPanel(props: {
  token: string;
  period: SettlementPeriod;
  batch: SettlementBatch;
  enableConclusions?: boolean;
  onSession: () => void;
  onBack: () => void;
}) {
  const { token, period, batch, onSession, onBack } = props;
  const [page, setPage] = useState(1);
  const load = useCallback(
    (signal: AbortSignal) => fetchWaybills(token, period.id, batch.id, page, signal),
    [token, period.id, batch.id, page]
  );
  const read = useBatchRead(load, onSession);
  return (
    <section aria-labelledby="waybills-heading" className="space-y-3">
      <h2
        id="waybills-heading"
        className="console-card-title truncate"
        title={batch.external_batch_ref}
      >
        Vận đơn của lô {batch.external_batch_ref}
      </h2>
      {props.enableConclusions && (
        <BatchConclusion
          token={token}
          periodId={period.id}
          batchId={batch.id}
          onSession={onSession}
        />
      )}
      {read.loading && <LoadingPanel label="Đang tải vận đơn của lô" />}
      {read.failure && (
        <ReadFailure
          failure={read.failure}
          title="Chưa tải được vận đơn của lô"
          onRetry={read.retry}
          onBack={onBack}
        />
      )}
      {read.data && (
        <>
          <WaybillTotals totals={read.data.totals} />
          <SectionCard ariaLabel="Danh sách vận đơn của lô">
            <div className="space-y-3">
              <WaybillTable lines={read.data.items} />
              <Pager
                page={page}
                full={read.data.items.length === PAGE_SIZE}
                label="Trang vận đơn"
                onPage={setPage}
              />
              <CorrelationId disclosure value={read.data.correlationId} />
            </div>
          </SectionCard>
        </>
      )}
    </section>
  );
}

/** A2 batches of one period with the period totals; FEAT-BAT-02 B adds `renderActions`. */
function BatchesPanel(props: {
  token: string;
  period: SettlementPeriod;
  onSession: () => void;
  onBack: () => void;
  renderActions?: RowActions;
  renderPeriodActions?: PeriodActions;
  enableConclusions?: boolean;
}) {
  const { token, period, onSession, onBack, renderActions, renderPeriodActions } = props;
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<SettlementBatch | null>(null);
  const load = useCallback(
    (signal: AbortSignal) => fetchBatches(token, period.id, page, signal),
    [token, period.id, page]
  );
  const read = useBatchRead(load, onSession);
  const toPage = (next: number) => {
    setOpen(null);
    setPage(next);
  };
  return (
    <>
      <section aria-labelledby="batches-heading" className="space-y-3">
        <h2 id="batches-heading" className="console-card-title">
          Lô của kỳ {formatDate(period.period_start)} – {formatDate(period.period_end)}
        </h2>
        {renderPeriodActions && (
          <SectionCard ariaLabel="Ghi nhận lô đối soát">
            {renderPeriodActions({ period, reload: read.retry })}
          </SectionCard>
        )}
        {read.loading && <LoadingPanel label="Đang tải lô của kỳ" />}
        {read.failure && (
          <ReadFailure
            failure={read.failure}
            title="Chưa tải được lô của kỳ"
            onRetry={read.retry}
            onBack={onBack}
          />
        )}
        {read.data && (
          <>
            <PeriodTotals totals={read.data.totals} />
            <SectionCard ariaLabel="Danh sách lô đối soát">
              <div className="space-y-3">
                <BatchTable
                  batches={read.data.items}
                  openId={open?.id ?? null}
                  onOpen={setOpen}
                  renderActions={renderActions && ((batch) => renderActions(batch, period))}
                />
                <Pager
                  page={page}
                  full={read.data.items.length === PAGE_SIZE}
                  label="Trang lô"
                  onPage={toPage}
                />
                <CorrelationId disclosure value={read.data.correlationId} />
              </div>
            </SectionCard>
          </>
        )}
      </section>
      {open && read.data && (
        <WaybillsPanel
          key={open.id}
          token={token}
          period={period}
          batch={open}
          enableConclusions={props.enableConclusions}
          onSession={onSession}
          onBack={onBack}
        />
      )}
    </>
  );
}

/**
 * SCR-BATCH-01 (FEAT-BAT-01 Slice B, D21–D25): pick a period, read its batches and a batch's
 * member waybills. Read-only unless FEAT-BAT-02 B plugs in its record actions; mount with
 * `key={token}` so a new sign-in starts empty.
 */
export function SettlementBatchesScreen({
  token,
  onSession,
  renderActions,
  renderPeriodActions,
  enableConclusions,
}: {
  token: string;
  onSession: () => void;
  renderActions?: RowActions;
  renderPeriodActions?: PeriodActions;
  enableConclusions?: boolean;
}) {
  const [periodId, setPeriodId] = useState('');
  const loadPeriods = useCallback((signal: AbortSignal) => fetchPeriods(token, signal), [token]);
  const periods = useBatchRead(loadPeriods, onSession);
  const period = periods.data?.items.find((p) => p.id === periodId) ?? null;
  const back = () => {
    setPeriodId('');
    periods.retry();
  };

  if (periods.loading) return <LoadingPanel label="Đang tải kỳ đối soát" />;
  if (periods.failure)
    return (
      <ReadFailure
        failure={periods.failure}
        title="Chưa tải được kỳ đối soát"
        onRetry={periods.retry}
      />
    );
  const list = periods.data?.items ?? [];
  if (list.length === 0)
    return (
      <SectionCard>
        <EmptyState
          title="Chưa có kỳ đối soát"
          description="Chưa có kỳ nào cho các tài khoản hãng bạn được giao."
          variant="plain"
          testId="periods-empty"
        />
      </SectionCard>
    );
  const accounts = [...new Set(list.map((p) => p.carrier_account_id))];
  return (
    <div className="space-y-4">
      <FilterBar
        label="Lọc lô theo kỳ đối soát"
        idPrefix="settlement-batches"
        fields={[
          {
            id: 'period',
            label: 'Kỳ đối soát',
            kind: 'select',
            value: periodId,
            allLabel: 'Chọn một kỳ',
            options: list.map((p) => ({
              value: p.id,
              label: periodLabel(p, accounts.indexOf(p.carrier_account_id) + 1),
            })),
          },
        ]}
        onChange={(_, value) => setPeriodId(value)}
        onClear={() => setPeriodId('')}
      />
      {list.length === PERIOD_PAGE_SIZE && (
        <p className="text-xs text-(--text-secondary)">Đang hiện {PERIOD_PAGE_SIZE} kỳ mới nhất.</p>
      )}
      {period && (
        <BatchesPanel
          key={period.id}
          token={token}
          period={period}
          onSession={onSession}
          onBack={back}
          renderActions={renderActions}
          renderPeriodActions={renderPeriodActions}
          enableConclusions={enableConclusions}
        />
      )}
    </div>
  );
}
