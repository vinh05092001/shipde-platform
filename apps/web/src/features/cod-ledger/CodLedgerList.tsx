'use client';

import React, { useCallback, useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import type { CodLedgerState } from '@shipde/contracts';
import {
  CorrelationId,
  ErrorPanel,
  ForbiddenPanel,
  LoadingPanel,
} from '@/components/notifications/StatePanels';
import { Money } from '@/components/ui/OperationalComponents';
import {
  CARRIERS,
  PAGE_SIZE,
  STATES,
  type CarrierFilter,
  validateLedgerPeriod,
} from './cod-ledger-api';
import { CodLedgerRow, LEDGER_COLUMNS } from './CodLedgerRow';
import { CARRIER_LABEL, STATE_BADGE } from './labels';
import type { LedgerSession } from './session-end';
import { useCodLedger } from './useCodLedger';

/** FEAT-COD-01 Slice B: the COD ledger screen over listCodLedger. */
export function CodLedgerList({
  token,
  onSessionInvalid,
}: {
  token: string;
  /** Receives each 401 report (status line, then body id), which the page keeps beside its sign-in panel. */
  onSessionInvalid: (session: LedgerSession, correlationId: string | null) => void;
}) {
  // The API filters by carrier and period, so the state filter narrows the loaded page (D2).
  const [state, setState] = useState<'' | CodLedgerState>('');
  const [fromDraft, setFromDraft] = useState<string | null>(null);
  const [toDraft, setToDraft] = useState<string | null>(null);
  const [periodError, setPeriodError] = useState<string | null>(null);
  // A new address (link, Back or Forward) replaces the filters, so the inputs drop their edits.
  const onRestore = useCallback(() => {
    setFromDraft(null);
    setToDraft(null);
    setPeriodError(null);
    setState('');
  }, []);
  const {
    carrier,
    period,
    setCarrier,
    setPeriod,
    setFilters,
    page,
    setPage,
    retry,
    loading,
    data,
    failure,
  } = useCodLedger(token, onSessionInvalid, onRestore);
  // Untouched inputs show the applied period, so a period opened from the address is visible.
  const fromValue = fromDraft ?? period?.from ?? '';
  const toValue = toDraft ?? period?.to ?? '';
  const items = data?.items ?? [];
  const bankLegs = data?.bankLegs ?? null;
  const summary = data?.summary ?? null;
  const showBankColumn = bankLegs !== null;
  const colSpan = showBankColumn ? LEDGER_COLUMNS + 1 : LEDGER_COLUMNS;
  const shown = state === '' ? items : items.filter((entry) => entry.state === state);
  const error = failure?.error ?? null;

  if (error?.kind === 'forbidden') {
    return (
      <ForbiddenPanel
        message={error.message}
        correlationId={failure?.correlationId ?? null}
        links={[{ href: '/', label: 'Về bảng điều khiển' }]}
      />
    );
  }

  const changeCarrier = (next: CarrierFilter) => {
    setState('');
    setCarrier(next);
  };
  const applyPeriod = (event: React.FormEvent) => {
    event.preventDefault();
    const check = validateLedgerPeriod(fromValue, toValue);
    if (!check.ok) {
      setPeriodError(check.error);
      return;
    }
    setPeriodError(null);
    setState('');
    setPeriod(check.period);
  };
  const clearAllFilters = () => {
    setFromDraft('');
    setToDraft('');
    setPeriodError(null);
    setState('');
    setFilters({ carrier: '', period: null });
  };
  const changePage = (next: number) => {
    setState('');
    setPage(next);
  };
  let emptyTitle = 'Chưa có vận đơn COD nào đã giao';
  if (page > 1) emptyTitle = 'Trang này không còn dòng nào';
  else if (period !== null) emptyTitle = 'Không có vận đơn COD nào trong kỳ giao này';
  else if (carrier !== '') emptyTitle = 'Không có vận đơn COD nào của hãng này';

  return (
    <div className="space-y-4">
      <form
        className="flex flex-wrap items-end gap-3"
        aria-label="Lọc sổ COD"
        onSubmit={applyPeriod}
        noValidate
      >
        <label className="flex flex-col gap-1 text-sm font-semibold">
          Hãng vận chuyển
          <select
            className="modern-input"
            value={carrier}
            onChange={(event) => changeCarrier(event.target.value as CarrierFilter)}
          >
            <option value="">Tất cả hãng</option>
            {CARRIERS.map((code) => (
              <option key={code} value={code}>
                {CARRIER_LABEL[code]}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm font-semibold">
          Giao từ
          <input
            type="text"
            className="modern-input w-40 tabular-nums"
            placeholder="YYYY-MM-DD"
            value={fromValue}
            aria-invalid={periodError !== null}
            onChange={(event) => setFromDraft(event.target.value)}
          />
        </label>
        <label className="flex flex-col gap-1 text-sm font-semibold">
          Giao đến
          <input
            type="text"
            className="modern-input w-40 tabular-nums"
            placeholder="YYYY-MM-DD"
            value={toValue}
            aria-invalid={periodError !== null}
            onChange={(event) => setToDraft(event.target.value)}
          />
        </label>
        <button type="submit" data-testid="cod-period-apply" className="btn-secondary">
          Lọc kỳ giao
        </button>
        {period && (
          <button
            type="button"
            data-testid="cod-period-clear"
            className="btn-secondary"
            onClick={() => {
              setFromDraft('');
              setToDraft('');
              setPeriodError(null);
              setState('');
              setPeriod(null);
            }}
          >
            Xoá kỳ
          </button>
        )}
        {(carrier !== '' || period !== null) && (
          <button type="button" className="btn-secondary" onClick={clearAllFilters}>
            Xóa bộ lọc
          </button>
        )}
      </form>
      {periodError && (
        <p
          role="alert"
          data-testid="cod-period-error"
          className="text-sm text-(--status-risk-text)"
        >
          {periodError}
        </p>
      )}

      {!loading && !error && summary && (
        <section
          data-testid="cod-ledger-summary"
          aria-label="Tổng hợp sổ COD theo trạng thái trong kỳ"
          className="modern-card space-y-3 p-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-semibold">
              Tổng hợp kỳ giao {summary.from} → {summary.to}
            </h2>
            <p className="text-xs text-(--text-secondary) tabular-nums">
              {summary.total.shipment_count} vận đơn · Đã về NH: {summary.total.bank_received_count}
            </p>
          </div>
          <dl className="grid gap-3 text-sm sm:grid-cols-3">
            <div>
              <dt className="text-xs text-(--text-secondary)">Tổng COD dự kiến</dt>
              <dd className="font-semibold tabular-nums">
                <Money amount={summary.total.expected_cod_vnd} />
              </dd>
            </div>
            <div>
              <dt className="text-xs text-(--text-secondary)">Tổng COD hãng báo (1 bảng kê)</dt>
              <dd className="font-semibold tabular-nums">
                {summary.total.carrier_reported_cod_vnd !== null ? (
                  <Money amount={summary.total.carrier_reported_cod_vnd} />
                ) : (
                  '—'
                )}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-(--text-secondary)">Tổng COD đã về ngân hàng</dt>
              <dd className="font-semibold text-(--status-ok-text) tabular-nums">
                <Money amount={summary.total.bank_received_cod_vnd} />
              </dd>
            </div>
          </dl>
        </section>
      )}

      {!loading && !error && items.length > 0 && (
        <fieldset className="flex flex-wrap items-center gap-2 text-sm">
          <legend className="mb-1 font-semibold">Trạng thái trên trang {page}</legend>
          {(['', ...STATES] as const).map((code) => {
            const count =
              code === '' ? items.length : items.filter((entry) => entry.state === code).length;
            return (
              <button
                key={code || 'all'}
                type="button"
                className="btn-secondary"
                aria-pressed={state === code}
                onClick={() => setState(code)}
              >
                {code === '' ? 'Tất cả' : STATE_BADGE[code].label}{' '}
                <span className="tabular-nums">({count})</span>
              </button>
            );
          })}
        </fieldset>
      )}

      {loading ? (
        <LoadingPanel label="Đang tải sổ COD" />
      ) : error?.kind === 'validation' ? (
        <section role="alert" data-testid="state-validation" className="modern-card space-y-3 p-6">
          <h2 className="flex items-center gap-2 font-semibold">
            <AlertTriangle aria-hidden="true" className="h-5 w-5 text-(--status-warn-text)" />
            Không áp dụng được bộ lọc
          </h2>
          <p className="text-sm text-(--text-secondary)">{error.message}</p>
          <CorrelationId value={failure?.correlationId ?? null} />
          <button type="button" className="btn-secondary" onClick={clearAllFilters}>
            Xoá bộ lọc và tải lại
          </button>
        </section>
      ) : error ? (
        <ErrorPanel
          title="Không tải được sổ COD"
          error={{ message: error.message, correlationId: failure?.correlationId ?? null }}
          onRetry={retry}
        />
      ) : items.length === 0 ? (
        <section data-testid="state-empty" className="modern-card space-y-3 p-6 text-center">
          <h2 className="font-semibold">{emptyTitle}</h2>
          {page > 1 && (
            <button type="button" className="btn-secondary" onClick={() => changePage(page - 1)}>
              Về trang trước
            </button>
          )}
          {page === 1 && (carrier !== '' || period !== null) && (
            <button type="button" className="btn-secondary" onClick={clearAllFilters}>
              Xoá bộ lọc
            </button>
          )}
        </section>
      ) : (
        <div
          role="region"
          aria-label="Bảng sổ COD theo vận đơn"
          tabIndex={0}
          className="relative overflow-x-auto rounded-xl border border-(--border-subtle) bg-(--bg-card) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--border-focus)"
        >
          <table className="modern-table" data-testid="ledger-table">
            <caption className="sr-only">Sổ COD theo vận đơn, trang {page}</caption>
            <thead>
              <tr>
                <th scope="col">Mã vận đơn</th>
                <th scope="col">Mã đơn</th>
                <th scope="col">Hãng</th>
                <th scope="col">Giao lúc</th>
                <th scope="col" className="text-right">
                  COD dự kiến
                </th>
                <th scope="col" className="text-right">
                  COD hãng báo
                </th>
                <th scope="col" className="text-right">
                  Chênh lệch
                </th>
                {showBankColumn && (
                  <th scope="col" className="text-right">
                    Tiền về ngân hàng
                  </th>
                )}
                <th scope="col">Trạng thái</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((entry) => (
                <CodLedgerRow
                  key={entry.shipment_id}
                  entry={entry}
                  bankLeg={bankLegs?.get(entry.shipment_id)}
                  showBankColumn={showBankColumn}
                />
              ))}
              {shown.length === 0 && (
                <tr data-testid="state-filter-empty">
                  <td colSpan={colSpan} className="text-center text-(--text-secondary)">
                    Không có dòng nào ở trạng thái này trên trang {page}.{' '}
                    <button type="button" className="btn-secondary" onClick={() => setState('')}>
                      Hiện tất cả
                    </button>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      <nav aria-label="Phân trang" className="flex items-center justify-end gap-3 text-sm">
        <button
          type="button"
          className="btn-secondary"
          disabled={loading || page <= 1}
          onClick={() => changePage(page - 1)}
        >
          Trang trước
        </button>
        <span className="tabular-nums" aria-live="polite">
          Trang {page}
        </span>
        <button
          type="button"
          className="btn-secondary"
          disabled={loading || items.length < PAGE_SIZE}
          onClick={() => changePage(page + 1)}
        >
          Trang sau
        </button>
      </nav>
    </div>
  );
}
