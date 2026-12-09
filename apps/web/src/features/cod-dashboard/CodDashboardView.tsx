'use client';

import React, { useCallback, useRef, useState } from 'react';
import { EmptyState } from '@/components/ui/EmptyState';
import { AlertTriangle, CalendarDays } from 'lucide-react';
import {
  CorrelationId,
  ErrorPanel,
  ForbiddenPanel,
  LoadingPanel,
} from '@/components/notifications/StatePanels';
import { CARRIERS, type CarrierFilter } from '@/features/cod-ledger/cod-ledger-api';
import { CARRIER_LABEL } from '@/features/cod-ledger/labels';
import type { LedgerSession } from '@/features/cod-ledger/session-end';
import { CodDashboardFigures, viDay } from './CodDashboardFigures';
import { useCodDashboard } from './useCodDashboard';

/** Fixed text per failure kind: server messages are never shown (D13). */
const TEXT = {
  forbidden: 'Vai trò của bạn chưa được cấp quyền xem và kiểm tra đối soát COD.',
  validation:
    'Khoảng ngày hoặc hãng không hợp lệ: tối đa 92 ngày, ngày bắt đầu không sau ngày kết thúc hay hôm nay.',
  unavailable: 'Chưa tải được bảng điều khiển COD. Dữ liệu không thay đổi.',
};

type Draft = { from: string | null; to: string | null; carrier: CarrierFilter | null };
const UNTOUCHED: Draft = { from: null, to: null, carrier: null };

/** FEAT-DASH-04 Slice B: the Batch/COD dashboard over getCodDashboard (D9–D13). */
export function CodDashboardView({
  token,
  onSessionInvalid,
}: {
  token: string;
  onSessionInvalid: (session: LedgerSession, correlationId: string | null) => void;
}) {
  // Inputs show the user's edits over the answered window, so the server default fills them (D10).
  const fromInput = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState<Draft>(UNTOUCHED);
  // Back/Forward restore the query from the URL, so the inputs drop their edits.
  const clearDraft = useCallback(() => setDraft(UNTOUCHED), []);
  const { query, apply, reset, retry, loading, data, failure } = useCodDashboard(
    token,
    onSessionInvalid,
    clearDraft
  );
  const dashboard = data?.dashboard ?? null;
  const from = draft.from ?? dashboard?.from ?? query.from;
  const to = draft.to ?? dashboard?.to ?? query.to;
  const carrier = draft.carrier ?? query.carrier;
  const error = failure?.error ?? null;
  const correlationId = failure?.correlationId ?? null;

  if (error?.kind === 'forbidden') {
    return (
      <ForbiddenPanel
        message={TEXT.forbidden}
        correlationId={correlationId}
        links={[{ href: '/', label: 'Về bảng điều khiển' }]}
      />
    );
  }

  const resetWindow = () => {
    setDraft(UNTOUCHED);
    reset();
  };
  const filtered = Boolean(
    query.from ||
      query.to ||
      query.carrier ||
      draft.from !== null ||
      draft.to !== null ||
      draft.carrier !== null
  );

  return (
    <div className="console-stack">
      <form
        className="flex flex-wrap items-end gap-3"
        aria-label="Khoảng ngày giao và hãng"
        onSubmit={(event) => {
          event.preventDefault();
          apply({ from, to, carrier });
        }}
      >
        <label className="flex flex-col gap-1 console-label">
          Giao từ ngày
          <input
            type="date"
            className="modern-input"
            ref={fromInput}
            value={from}
            onChange={(event) => setDraft({ ...draft, from: event.target.value })}
          />
        </label>
        <label className="flex flex-col gap-1 console-label">
          Đến ngày
          <input
            type="date"
            className="modern-input"
            value={to}
            onChange={(event) => setDraft({ ...draft, to: event.target.value })}
          />
        </label>
        <label className="flex flex-col gap-1 console-label">
          Hãng vận chuyển
          <select
            className="modern-input"
            value={carrier}
            onChange={(event) => {
              // A carrier choice applies at once over the last applied window; edited dates stay
              // in the inputs as a draft until "Xem số liệu".
              const next = event.target.value as CarrierFilter;
              setDraft({ ...draft, carrier: next });
              apply({ from: query.from, to: query.to, carrier: next });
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
          Xem số liệu
        </button>
        {filtered && (
          <button type="button" className="btn-secondary" onClick={resetWindow}>
            Xóa bộ lọc
          </button>
        )}
      </form>

      {loading ? (
        <LoadingPanel label="Đang tải bảng điều khiển COD" />
      ) : error?.kind === 'validation' ? (
        <section
          role="alert"
          data-testid="state-validation"
          className="modern-card console-card-pad space-y-3"
        >
          <h2 className="flex items-center gap-2 console-card-title">
            <AlertTriangle aria-hidden="true" className="h-5 w-5 text-(--status-warn-text)" />
            Không áp dụng được khoảng ngày
          </h2>
          <p className="text-sm text-(--text-secondary)">{TEXT.validation}</p>
          <CorrelationId value={correlationId} />
          <button type="button" className="btn-secondary" onClick={resetWindow}>
            Dùng khoảng mặc định
          </button>
        </section>
      ) : error || !dashboard ? (
        <ErrorPanel
          title="Không tải được bảng điều khiển COD"
          error={{ message: TEXT.unavailable, correlationId }}
          onRetry={retry}
        />
      ) : (
        <>
          <p className="text-sm text-(--text-secondary)" data-testid="window">
            Vận đơn có thu hộ đã giao từ {viDay(dashboard.from)} đến {viDay(dashboard.to)} (giờ Việt
            Nam)
            {dashboard.carrier_code ? `, hãng ${CARRIER_LABEL[dashboard.carrier_code]}` : ''}.
            &quot;Xem sổ COD&quot; mở toàn bộ sổ của hãng, không giới hạn theo khoảng ngày này.
          </p>
          {dashboard.totals.shipment_count === 0 ? (
            <EmptyState
              icon={CalendarDays}
              testId="state-empty"
              title="Không có đơn COD đã giao trong kỳ"
              description="Hãy chọn khoảng ngày khác hoặc bỏ lọc hãng."
            >
              {query.from || query.to || query.carrier ? (
                <button type="button" className="btn-primary" onClick={resetWindow}>
                  Dùng khoảng mặc định
                </button>
              ) : (
                <button
                  type="button"
                  className="btn-primary"
                  onClick={() => fromInput.current?.focus()}
                >
                  Chọn khoảng ngày
                </button>
              )}
            </EmptyState>
          ) : (
            <CodDashboardFigures dashboard={dashboard} />
          )}
        </>
      )}
    </div>
  );
}
