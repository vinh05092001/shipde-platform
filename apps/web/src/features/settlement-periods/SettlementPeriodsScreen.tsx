'use client';

import type { SettlementPeriod } from '@shipde/contracts';
import React, { useEffect, useRef, useState } from 'react';
import { CorrelationId, LoadingPanel } from '@/components/notifications/StatePanels';
import { Button } from '@/components/ui/button';
import { OpenPeriodDialog } from './OpenPeriodDialog';
import { StatCard } from '@/components/ui/StatCard';
import {
  carrierAccountLabels,
  useCarrierAccountLabels,
} from '@/features/carriers/accounts/useCarrierAccountLabels';
import { formatDate, STATUS_LABEL } from './labels';
import { ListFailure, PeriodTable } from './PeriodTable';
import { listPeriods, PAGE_SIZE, PeriodError } from './period-api';
import { TransitionDialog } from './TransitionDialog';

type Query = { page: number };
type Result = { query: Query; periods: SettlementPeriod[] | null; failure: PeriodError | null };

/**
 * D13: the settlement periods of the shop with the close and reopen dialog. Every query (page,
 * retry, re-read after a stale answer) is a new object; only its own answer renders.
 */
export function SettlementPeriodsScreen({
  token,
  onSession,
  canOpen = false,
}: {
  token: string;
  onSession: () => void;
  canOpen?: boolean;
}) {
  const accountLabel = carrierAccountLabels(useCarrierAccountLabels(token));
  const [query, setQuery] = useState<Query>({ page: 1 });
  const [result, setResult] = useState<Result | null>(null);
  const [opening, setOpening] = useState(false);
  const [active, setActive] = useState<SettlementPeriod | null>(null);
  const [notice, setNotice] = useState<{ text: string; correlationId: string | null } | null>(null);
  const session = useRef(onSession);
  useEffect(() => {
    session.current = onSession;
  }, [onSession]);

  useEffect(() => {
    const abort = new AbortController();
    listPeriods(token, query.page, abort.signal).then(
      (periods) => setResult({ query, periods, failure: null }),
      (caught: unknown) => {
        if (abort.signal.aborted) return;
        const failure =
          caught instanceof PeriodError ? caught : new PeriodError('unavailable', null);
        if (failure.kind === 'session') session.current();
        setResult({ query, periods: null, failure });
      }
    );
    return () => abort.abort();
  }, [token, query]);

  const current = result?.query === query ? result : null;
  const reload = (page = query.page) => setQuery({ page });
  const periods = current?.periods ?? [];
  const openCount = periods.filter(({ status }) => status === 'OPEN').length;
  const closedCount = periods.length - openCount;

  const done = ({
    period,
    correlationId,
  }: {
    period: SettlementPeriod;
    correlationId: string | null;
  }) => {
    // D15: the row changes only from the decoded answer for this period.
    setResult((r) =>
      r?.periods ? { ...r, periods: r.periods.map((p) => (p.id === period.id ? period : p)) } : r
    );
    setActive(null);
    const range = `${formatDate(period.period_start)} – ${formatDate(period.period_end)}`;
    setNotice({ text: `Kỳ ${range}: ${STATUS_LABEL[period.status]}.`, correlationId });
  };

  return (
    <div className="space-y-4">
      {canOpen && (
        <div className="flex justify-end">
          <Button
            type="button"
            onClick={() => {
              setNotice(null);
              setOpening(true);
            }}
          >
            Mở kỳ đối soát
          </Button>
        </div>
      )}
      {notice && (
        <div
          role="status"
          data-testid="period-notice"
          className="modern-card space-y-1 p-4 text-sm"
        >
          <p>{notice.text}</p>
          <CorrelationId value={notice.correlationId} disclosure />
        </div>
      )}
      {!current ? (
        <LoadingPanel label="Đang tải kỳ đối soát" />
      ) : current.failure ? (
        <ListFailure failure={current.failure} onRetry={() => reload()} />
      ) : (
        <>
          {periods.length > 0 && (
            <div className="grid grid-cols-2 gap-3" role="group" aria-label="Kỳ trên trang này">
              <StatCard
                label="Đang mở trên trang"
                value={openCount}
                tone={openCount > 0 ? 'ok' : 'neutral'}
              />
              <StatCard
                label="Đã đóng trên trang"
                value={closedCount}
                tone={closedCount > 0 ? 'info' : 'neutral'}
              />
            </div>
          )}
          <PeriodTable
            periods={periods}
            accountLabel={accountLabel}
            onAction={(period) => {
              setNotice(null);
              setActive(period);
            }}
          />
          {(query.page > 1 || (current.periods?.length ?? 0) === PAGE_SIZE) && (
            <nav aria-label="Trang kỳ đối soát" className="flex justify-end gap-2 text-sm">
              <button
                type="button"
                className="btn-secondary"
                disabled={query.page === 1}
                onClick={() => reload(query.page - 1)}
              >
                Trang trước
              </button>
              <span aria-current="page">Trang {query.page}</span>
              <button
                type="button"
                className="btn-secondary"
                disabled={(current.periods?.length ?? 0) < PAGE_SIZE}
                onClick={() => reload(query.page + 1)}
              >
                Trang sau
              </button>
            </nav>
          )}
        </>
      )}
      {canOpen && opening && (
        <OpenPeriodDialog
          token={token}
          onSession={onSession}
          onClose={() => setOpening(false)}
          onRefresh={() => reload(1)}
          onDone={(correlationId) => {
            setOpening(false);
            setNotice({ text: 'Đã mở kỳ đối soát.', correlationId });
            reload(1);
          }}
        />
      )}
      {active && (
        <TransitionDialog
          key={active.id}
          token={token}
          period={active}
          onDone={done}
          onStale={() => reload()}
          onSession={onSession}
          onClose={() => setActive(null)}
        />
      )}
    </div>
  );
}
