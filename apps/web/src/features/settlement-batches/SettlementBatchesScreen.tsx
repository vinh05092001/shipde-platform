'use client';

import React, { useCallback, useId, useState } from 'react';
import type { SettlementBatch, SettlementPeriod } from '@shipde/contracts';
import { CorrelationId, LoadingPanel } from '@/components/notifications/StatePanels';
import {
  PAGE_SIZE,
  PERIOD_PAGE_SIZE,
  fetchBatches,
  fetchPeriods,
  fetchWaybills,
} from './batch-api';
import { BatchTable, PeriodTotals } from './BatchTable';
import { WaybillTable, WaybillTotals } from './BatchWaybills';
import { PERIOD_STATUS, formatDate, shortId } from './labels';
import { Pager, ReadFailure } from './ReadFailure';
import { useBatchRead } from './useBatchRead';

/** FEAT-BAT-02 B (D11): row actions see their period; period actions can reload the list. */
export type RowActions = (batch: SettlementBatch, period: SettlementPeriod) => React.ReactNode;
export type PeriodActions = (ctx: {
  period: SettlementPeriod;
  reload: () => void;
}) => React.ReactNode;

const periodLabel = (p: SettlementPeriod) =>
  `${formatDate(p.period_start)} – ${formatDate(p.period_end)} · tài khoản ${shortId(p.carrier_account_id)} · ${PERIOD_STATUS[p.status]}`;

/** A3 member waybills of one batch, paged, with the whole-batch totals and both flags. */
function WaybillsPanel(props: {
  token: string;
  period: SettlementPeriod;
  batch: SettlementBatch;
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
    <section aria-labelledby="waybills-heading" className="modern-card space-y-4 p-5">
      <h2 id="waybills-heading" className="text-base font-semibold">
        Vận đơn của lô <span className="font-mono">{batch.external_batch_ref}</span>
      </h2>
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
          <WaybillTable lines={read.data.items} />
          <Pager
            page={page}
            full={read.data.items.length === PAGE_SIZE}
            label="Trang vận đơn"
            onPage={setPage}
          />
          <CorrelationId value={read.data.correlationId} />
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
      <section aria-labelledby="batches-heading" className="modern-card space-y-4 p-5">
        <h2 id="batches-heading" className="text-base font-semibold">
          Lô của kỳ {formatDate(period.period_start)} – {formatDate(period.period_end)}
        </h2>
        {renderPeriodActions?.({ period, reload: read.retry })}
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
            <CorrelationId value={read.data.correlationId} />
          </>
        )}
      </section>
      {open && read.data && (
        <WaybillsPanel
          key={open.id}
          token={token}
          period={period}
          batch={open}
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
}: {
  token: string;
  onSession: () => void;
  renderActions?: RowActions;
  renderPeriodActions?: PeriodActions;
}) {
  const selectId = useId();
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
      <section data-testid="periods-empty" className="modern-card space-y-2 p-5">
        <h2 className="font-semibold">Chưa có kỳ đối soát</h2>
        <p className="text-sm text-(--text-secondary)">
          Chưa có kỳ nào cho các tài khoản hãng bạn được giao. Kỳ được mở qua API đối soát.
        </p>
      </section>
    );
  return (
    <div className="space-y-4">
      <section className="modern-card space-y-2 p-5">
        <label htmlFor={selectId} className="block text-sm font-medium">
          Kỳ đối soát
        </label>
        <select
          id={selectId}
          value={periodId}
          onChange={(event) => setPeriodId(event.target.value)}
          className="modern-input w-full"
        >
          <option value="">Chọn một kỳ</option>
          {list.map((p) => (
            <option key={p.id} value={p.id}>
              {periodLabel(p)}
            </option>
          ))}
        </select>
        {list.length === PERIOD_PAGE_SIZE && (
          <p className="text-xs text-(--text-secondary)">
            Đang hiện {PERIOD_PAGE_SIZE} kỳ mới nhất.
          </p>
        )}
      </section>
      {period && (
        <BatchesPanel
          key={period.id}
          token={token}
          period={period}
          onSession={onSession}
          onBack={back}
          renderActions={renderActions}
          renderPeriodActions={renderPeriodActions}
        />
      )}
    </div>
  );
}
