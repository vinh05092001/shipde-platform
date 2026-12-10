'use client';

import React, { useCallback, useState } from 'react';
import Link from 'next/link';
import {
  ArrowLeft,
  ArrowRight,
  Banknote,
  ListFilter,
  ReceiptText,
  RotateCcw,
  Search,
  Wallet,
  X,
} from 'lucide-react';
import type { CodLedgerState } from '@shipde/contracts';
import { CorrelationId, LoadingPanel } from '@/components/notifications/StatePanels';
import { EmptyState } from '@/components/ui/EmptyState';
import { FilterBar } from '@/components/ui/FilterBar';
import { SectionCard } from '@/components/ui/SectionCard';
import { StatCard } from '@/components/ui/StatCard';
import {
  CARRIERS,
  PAGE_SIZE,
  STATES,
  type CarrierFilter,
  validateLedgerPeriod,
} from './cod-ledger-api';
import { CodLedgerRow, LedgerAmount, LEDGER_COLUMNS } from './CodLedgerRow';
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
      <div role="alert" data-testid="state-forbidden">
        <EmptyState
          kind="forbidden"
          title="Bạn chưa có quyền xem sổ COD"
          description={error.message}
          action={
            <Link href="/" className="btn-secondary">
              <ArrowLeft size={16} aria-hidden="true" /> Về bảng điều khiển
            </Link>
          }
        >
          <CorrelationId disclosure value={failure?.correlationId ?? null} />
        </EmptyState>
      </div>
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
    <div className="grid min-w-0 gap-4">
      <SectionCard title="Bộ lọc" icon={ListFilter}>
        <FilterBar
          label="Lọc sổ COD"
          idPrefix="cod-ledger-filter"
          onSubmit={applyPeriod}
          onChange={(_id, value) => changeCarrier(value as CarrierFilter)}
          onClear={clearAllFilters}
          fields={[
            {
              id: 'carrier',
              kind: 'select',
              label: 'Hãng vận chuyển',
              value: carrier,
              appliedValue: '',
              allLabel: 'Tất cả hãng',
              options: CARRIERS.map((code) => ({ value: code, label: CARRIER_LABEL[code] })),
            },
            ...(
              [
                ['from', 'Giao từ', fromValue, setFromDraft],
                ['to', 'Giao đến', toValue, setToDraft],
              ] as const
            ).map(([id, label, value, setValue]) => ({
              id,
              label,
              kind: 'text' as const,
              value,
              appliedValue: '',
              renderControl: (inputId: string) => (
                <input
                  id={inputId}
                  type="text"
                  className="modern-input h-10 w-full min-w-0 rounded-md px-3 tabular-nums"
                  placeholder="YYYY-MM-DD"
                  value={value}
                  aria-invalid={periodError !== null}
                  aria-describedby={periodError ? 'cod-ledger-period-error' : undefined}
                  onChange={(event) => setValue(event.target.value)}
                />
              ),
            })),
          ]}
          showClear={false}
          trailing={
            <>
              <button type="submit" data-testid="cod-period-apply" className="btn-primary">
                <Search size={16} aria-hidden="true" /> Lọc kỳ giao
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
                  <X size={16} aria-hidden="true" /> Xoá kỳ
                </button>
              )}
              {(carrier !== '' || period !== null) && (
                <button type="button" className="btn-secondary" onClick={clearAllFilters}>
                  <X size={16} aria-hidden="true" /> Xóa bộ lọc
                </button>
              )}
            </>
          }
        />
        {periodError && (
          <p
            role="alert"
            id="cod-ledger-period-error"
            data-testid="cod-period-error"
            className="text-sm text-(--status-risk-text)"
          >
            {periodError}
          </p>
        )}
        {!loading && !error && items.length > 0 && (
          <fieldset className="mt-3 flex min-w-0 flex-wrap items-center gap-2 border-t border-(--border-card) pt-3 text-sm">
            <legend className="mb-1 font-semibold">Trạng thái trên trang {page}</legend>
            {(['', ...STATES] as const).map((code) => {
              const count =
                code === '' ? items.length : items.filter((entry) => entry.state === code).length;
              return (
                <button
                  key={code || 'all'}
                  type="button"
                  className="btn-secondary aria-pressed:border-(--primary) aria-pressed:bg-(--primary-subtle)"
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
      </SectionCard>

      {!loading && !error && summary && (
        <section
          data-testid="cod-ledger-summary"
          aria-label="Tổng hợp sổ COD theo trạng thái trong kỳ"
          className="grid min-w-0 gap-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 px-1">
            <h2 className="font-semibold">
              Tổng hợp kỳ giao {summary.from} → {summary.to}
            </h2>
            <p className="text-xs text-(--text-secondary) tabular-nums">
              {summary.total.shipment_count} vận đơn · Đã về NH: {summary.total.bank_received_count}
            </p>
          </div>
          <div className="grid min-w-0 gap-3 md:grid-cols-3">
            <StatCard
              label="Tổng COD dự kiến"
              icon={Wallet}
              tone={summary.total.expected_cod_vnd === 0 ? 'neutral' : 'brand'}
              value={<LedgerAmount amount={summary.total.expected_cod_vnd} />}
            />
            <StatCard
              label="Tổng COD hãng báo (1 bảng kê)"
              icon={ReceiptText}
              tone={summary.total.carrier_reported_cod_vnd ? 'info' : 'neutral'}
              value={
                summary.total.carrier_reported_cod_vnd === null ? (
                  '—'
                ) : (
                  <LedgerAmount amount={summary.total.carrier_reported_cod_vnd} />
                )
              }
            />
            <StatCard
              label="Tổng COD đã về ngân hàng"
              icon={Banknote}
              tone={summary.total.bank_received_cod_vnd === 0 ? 'neutral' : 'ok'}
              value={<LedgerAmount amount={summary.total.bank_received_cod_vnd} />}
            />
          </div>
        </section>
      )}

      {loading ? (
        <LoadingPanel label="Đang tải sổ COD" />
      ) : error?.kind === 'validation' ? (
        <div role="alert" data-testid="state-validation">
          <EmptyState
            kind="filtered"
            title="Không áp dụng được bộ lọc"
            description={error.message}
            action={
              <button type="button" className="btn-secondary" onClick={clearAllFilters}>
                <X size={16} aria-hidden="true" /> Xoá bộ lọc và tải lại
              </button>
            }
          >
            <CorrelationId disclosure value={failure?.correlationId ?? null} />
          </EmptyState>
        </div>
      ) : error ? (
        <EmptyState
          testId="state-error"
          kind="error"
          title="Không tải được sổ COD"
          description={error.message}
          action={
            <button type="button" className="btn-secondary" onClick={retry}>
              <RotateCcw size={16} aria-hidden="true" /> Thử lại
            </button>
          }
        >
          <CorrelationId disclosure value={failure?.correlationId ?? null} />
        </EmptyState>
      ) : items.length === 0 ? (
        <EmptyState
          testId="state-empty"
          kind={page > 1 || carrier || period ? 'filtered' : 'first-use'}
          title={emptyTitle}
          action={
            page > 1 ? (
              <button type="button" className="btn-secondary" onClick={() => changePage(page - 1)}>
                <ArrowLeft size={16} aria-hidden="true" /> Về trang trước
              </button>
            ) : carrier !== '' || period !== null ? (
              <button type="button" className="btn-secondary" onClick={clearAllFilters}>
                <X size={16} aria-hidden="true" /> Xoá bộ lọc
              </button>
            ) : undefined
          }
        />
      ) : (
        <SectionCard title="Vận đơn đã giao" icon={ReceiptText} flush>
          <div
            role="region"
            aria-label="Bảng sổ COD theo vận đơn"
            tabIndex={0}
            className="min-w-0 overflow-hidden focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--border-focus)"
          >
            <table
              role="table"
              className="block w-full text-sm xl:table xl:table-fixed"
              data-testid="ledger-table"
            >
              <caption className="sr-only">Sổ COD theo vận đơn, trang {page}</caption>
              <thead
                role="rowgroup"
                className="sr-only bg-(--bg-subtle) text-left text-meta text-(--text-secondary) xl:not-sr-only xl:table-header-group"
              >
                <tr role="row">
                  {[
                    { label: 'Mã vận đơn' },
                    { label: 'Mã đơn' },
                    { label: 'Hãng' },
                    { label: 'Giao lúc' },
                    { label: 'COD dự kiến', amount: true },
                    { label: 'COD hãng báo', amount: true },
                    { label: 'Chênh lệch', amount: true },
                    ...(showBankColumn
                      ? [{ label: 'Tiền về ngân hàng', amount: true, wide: true }]
                      : []),
                    { label: 'Trạng thái', wide: true },
                  ].map(({ label, amount, wide }) => (
                    <th
                      key={label}
                      scope="col"
                      role="columnheader"
                      className={`px-2 py-3 ${amount ? 'text-right' : ''} ${wide ? 'w-1/6' : ''}`}
                    >
                      <span className="block truncate" title={label}>
                        {label}
                      </span>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody role="rowgroup" className="block xl:table-row-group">
                {shown.map((entry) => (
                  <CodLedgerRow
                    key={entry.shipment_id}
                    entry={entry}
                    bankLeg={bankLegs?.get(entry.shipment_id)}
                    showBankColumn={showBankColumn}
                  />
                ))}
                {shown.length === 0 && (
                  <tr role="row" data-testid="state-filter-empty" className="block xl:table-row">
                    <td role="cell" colSpan={colSpan} className="block xl:table-cell">
                      <EmptyState
                        variant="plain"
                        kind="filtered"
                        title={`Không có dòng nào ở trạng thái này trên trang ${page}.`}
                        action={
                          <button
                            type="button"
                            className="btn-secondary"
                            onClick={() => setState('')}
                          >
                            Hiện tất cả
                          </button>
                        }
                      />
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </SectionCard>
      )}

      <nav aria-label="Phân trang" className="flex items-center justify-end gap-3 text-sm">
        <button
          type="button"
          className="btn-secondary"
          disabled={loading || page <= 1}
          onClick={() => changePage(page - 1)}
        >
          <ArrowLeft size={16} aria-hidden="true" /> Trang trước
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
          Trang sau <ArrowRight size={16} aria-hidden="true" />
        </button>
      </nav>
    </div>
  );
}
