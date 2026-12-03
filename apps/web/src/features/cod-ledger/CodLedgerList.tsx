'use client';

import React, { useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import type { CodLedgerState } from '@shipde/contracts';
import {
  CorrelationId,
  ErrorPanel,
  ForbiddenPanel,
  LoadingPanel,
} from '@/components/notifications/StatePanels';
import { CARRIERS, PAGE_SIZE, STATES, type CarrierFilter } from './cod-ledger-api';
import { CodLedgerRow, LEDGER_COLUMNS } from './CodLedgerRow';
import { CARRIER_LABEL, STATE_BADGE } from './labels';
import { useCodLedger } from './useCodLedger';

/** FEAT-COD-01 Slice B: the COD ledger screen over listCodLedger. */
export function CodLedgerList({
  token,
  onSessionInvalid,
}: {
  token: string;
  /** Receives the 401 correlation id, which the page keeps beside its sign-in panel. */
  onSessionInvalid: (correlationId: Promise<string>) => void;
}) {
  const { carrier, setCarrier, page, setPage, retry, loading, data, failure } = useCodLedger(
    token,
    onSessionInvalid
  );
  // The API filters by carrier only, so the state filter narrows the loaded page (D2).
  const [state, setState] = useState<'' | CodLedgerState>('');
  const items = data?.items ?? [];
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
  // The page swaps to the sign-in panel once the session is dropped.
  if (error?.kind === 'session') return null;

  const changeCarrier = (next: CarrierFilter) => {
    setState('');
    setCarrier(next);
  };
  const changePage = (next: number) => {
    setState('');
    setPage(next);
  };
  let emptyTitle = 'Chưa có vận đơn COD nào đã giao';
  if (page > 1) emptyTitle = 'Trang này không còn dòng nào';
  else if (carrier !== '') emptyTitle = 'Không có vận đơn COD nào của hãng này';

  return (
    <div className="space-y-4">
      <form
        className="flex flex-wrap items-end gap-3"
        aria-label="Lọc sổ COD"
        onSubmit={(event) => event.preventDefault()}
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
      </form>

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
          <button type="button" className="btn-secondary" onClick={() => changeCarrier('')}>
            Xoá bộ lọc và tải lại
          </button>
        </section>
      ) : error?.kind === 'stale-session' ? (
        <section
          role="alert"
          data-testid="state-stale-session"
          className="modern-card space-y-3 p-6"
        >
          <h2 className="font-semibold">Phiên đăng nhập đã thay đổi</h2>
          <p className="text-sm text-(--text-secondary)">{error.message}</p>
          <CorrelationId value={failure?.correlationId ?? null} />
          <button type="button" className="btn-secondary" onClick={() => window.location.reload()}>
            Tải lại trang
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
          <p className="text-sm text-(--text-secondary)">
            Mỗi dòng là một vận đơn đã giao có thu hộ, so COD dự kiến với số hãng báo trên bảng kê.
          </p>
          {page > 1 && (
            <button type="button" className="btn-secondary" onClick={() => changePage(page - 1)}>
              Về trang trước
            </button>
          )}
          {page === 1 && carrier !== '' && (
            <button type="button" className="btn-secondary" onClick={() => changeCarrier('')}>
              Xoá bộ lọc
            </button>
          )}
        </section>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-(--border-subtle) bg-(--bg-card)">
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
                <th scope="col">Trạng thái</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((entry) => (
                <CodLedgerRow key={entry.shipment_id} entry={entry} />
              ))}
              {shown.length === 0 && (
                <tr data-testid="state-filter-empty">
                  <td colSpan={LEDGER_COLUMNS} className="text-center text-(--text-secondary)">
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
