'use client';

import { InfoHint } from '@/components/ui/InfoHint';

import type { SettlementThreshold } from '@shipde/contracts';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  CorrelationId,
  ErrorPanel,
  ForbiddenPanel,
  LoadingPanel,
} from '@/components/notifications/StatePanels';
import { isUuid } from '@/features/cod-ledger/cod-ledger-api';
import { type SessionInvalid, SessionScreen } from '@/features/cod-ledger/SessionScreen';
import { beginLedgerSession, isCurrentSession } from '@/features/cod-ledger/session-end';
import { formatVnd } from '@/features/finding-cases/case-labels';
import {
  approveSettlementThreshold,
  buildSettlementThresholdInput,
  createSettlementThreshold,
  fetchEffectiveSettlementThreshold,
  isValidCalendarDate,
  listSettlementThresholds,
  SettlementThresholdError,
} from './settlement-thresholds-api';

const FORBIDDEN_LINKS = [
  { href: '/reconciliation/rates/versions', label: 'Về phiên bản bảng giá' },
  { href: '/dashboard', label: 'Về trang tổng quan' },
];

type ListState =
  | { kind: 'loading' }
  | { kind: 'forbidden'; correlationId: string | null }
  | { kind: 'error'; message: string; correlationId: string | null }
  | { kind: 'ready'; items: SettlementThreshold[]; correlationId: string };

type ActionFeedback =
  | { kind: 'none' }
  | { kind: 'success'; message: string; correlationId: string }
  | { kind: 'error'; message: string; correlationId: string | null };

type EffectiveState =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'result'; item: SettlementThreshold | null; correlationId: string; onDate: string }
  | { kind: 'error'; message: string; correlationId: string | null };

function SettlementThresholdsContent({
  token,
  onSessionInvalid,
}: {
  token: string;
  onSessionInvalid: SessionInvalid;
}) {
  const [listState, setListState] = useState<ListState>({ kind: 'loading' });
  const [accountFilter, setAccountFilter] = useState('');
  const [filterError, setFilterError] = useState<string | null>(null);
  const [appliedAccountFilter, setAppliedAccountFilter] = useState<string | undefined>(undefined);
  const [reloadTick, setReloadTick] = useState(0);

  const [carrierAccountId, setCarrierAccountId] = useState('');
  const [minimumRemittanceVnd, setMinimumRemittanceVnd] = useState('500000');
  const [sourceReference, setSourceReference] = useState('');
  const [effectiveFrom, setEffectiveFrom] = useState('2026-12-06');
  const [createError, setCreateError] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState(false);
  const [feedback, setFeedback] = useState<ActionFeedback>({ kind: 'none' });

  const [effAccountId, setEffAccountId] = useState('');
  const [effDate, setEffDate] = useState('2026-12-06');
  const [effValidation, setEffValidation] = useState<string | null>(null);
  const [effectiveState, setEffectiveState] = useState<EffectiveState>({ kind: 'idle' });

  const abortRef = useRef<AbortController | null>(null);

  const triggerReload = useCallback(() => {
    setListState({ kind: 'loading' });
    setReloadTick((n) => n + 1);
  }, []);

  useEffect(() => {
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    const session = beginLedgerSession(token);
    const tick = reloadTick;

    listSettlementThresholds(
      { carrierAccountId: appliedAccountFilter, page: 1, pageSize: 50 },
      ctrl.signal
    )
      .then((res) => {
        if (tick !== reloadTick || !isCurrentSession(session)) return;
        setListState({
          kind: 'ready',
          items: res.items,
          correlationId: res.correlationId,
        });
      })
      .catch((err: unknown) => {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        if (!isCurrentSession(session)) return;
        if (err instanceof SettlementThresholdError) {
          if (err.kind === 'session' || err.kind === 'stale-session') {
            onSessionInvalid(session, err.correlationId);
            return;
          }
          if (err.kind === 'forbidden') {
            setListState({ kind: 'forbidden', correlationId: err.correlationId });
            return;
          }
          setListState({
            kind: 'error',
            message: err.message,
            correlationId: err.correlationId,
          });
          return;
        }
        setListState({
          kind: 'error',
          message: 'Hệ thống chính sách ngưỡng chuyển khoản tạm thời không phản hồi.',
          correlationId: null,
        });
      });

    return () => {
      ctrl.abort();
    };
  }, [appliedAccountFilter, onSessionInvalid, reloadTick, token]);

  const handleFilterSubmit = useCallback(
    (e: React.FormEvent) => {
      e.preventDefault();
      setFilterError(null);
      const trimmed = accountFilter.trim();
      if (trimmed && !isUuid(trimmed)) {
        setFilterError('Mã tài khoản hãng lọc phải là UUID hợp lệ.');
        return;
      }
      setListState({ kind: 'loading' });
      setAppliedAccountFilter(trimmed || undefined);
      setReloadTick((n) => n + 1);
    },
    [accountFilter]
  );

  const handleCreateSubmit = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault();
      setCreateError(null);
      setFeedback({ kind: 'none' });

      const built = buildSettlementThresholdInput({
        carrierAccountId,
        minimumRemittanceVnd,
        sourceReference,
        effectiveFrom,
      });
      if ('error' in built) {
        setCreateError(built.error);
        return;
      }

      const session = beginLedgerSession(token);
      setBusyAction(true);
      try {
        const res = await createSettlementThreshold(built.input);
        if (!isCurrentSession(session)) return;
        setFeedback({
          kind: 'success',
          message: `Đã tạo bản nháp v${res.item.version} (${formatVnd(res.item.minimum_remittance_vnd)}, hiệu lực từ ${res.item.effective_from}).`,
          correlationId: res.correlationId,
        });
        setSourceReference('');
        triggerReload();
      } catch (err) {
        if (!isCurrentSession(session)) return;
        if (err instanceof SettlementThresholdError) {
          if (err.kind === 'session' || err.kind === 'stale-session') {
            onSessionInvalid(session, err.correlationId);
            return;
          }
          setFeedback({
            kind: 'error',
            message: err.message,
            correlationId: err.correlationId,
          });
          return;
        }
        setFeedback({
          kind: 'error',
          message: 'Không thể tạo bản nháp ngưỡng chuyển khoản.',
          correlationId: null,
        });
      } finally {
        setBusyAction(false);
      }
    },
    [
      carrierAccountId,
      effectiveFrom,
      minimumRemittanceVnd,
      onSessionInvalid,
      sourceReference,
      token,
      triggerReload,
    ]
  );

  const handleApprove = useCallback(
    async (id: string) => {
      setFeedback({ kind: 'none' });
      const session = beginLedgerSession(token);
      setBusyAction(true);
      try {
        const res = await approveSettlementThreshold(id);
        if (!isCurrentSession(session)) return;
        setFeedback({
          kind: 'success',
          message: `Đã phê duyệt phiên bản v${res.item.version} (${formatVnd(res.item.minimum_remittance_vnd)}, hiệu lực từ ${res.item.effective_from}).`,
          correlationId: res.correlationId,
        });
        triggerReload();
      } catch (err) {
        if (!isCurrentSession(session)) return;
        if (err instanceof SettlementThresholdError) {
          if (err.kind === 'session' || err.kind === 'stale-session') {
            onSessionInvalid(session, err.correlationId);
            return;
          }
          setFeedback({
            kind: 'error',
            message: err.message,
            correlationId: err.correlationId,
          });
          return;
        }
        setFeedback({
          kind: 'error',
          message: 'Không thể phê duyệt phiên bản ngưỡng chuyển khoản.',
          correlationId: null,
        });
      } finally {
        setBusyAction(false);
      }
    },
    [onSessionInvalid, token, triggerReload]
  );

  const handleEffectiveLookup = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault();
      setEffValidation(null);
      const acct = effAccountId.trim();
      const date = effDate.trim();
      if (!isUuid(acct)) {
        setEffValidation('Mã tài khoản hãng tra cứu hiệu lực phải là UUID hợp lệ.');
        return;
      }
      if (!isValidCalendarDate(date)) {
        setEffValidation('Ngày tra cứu phải là ngày lịch hợp lệ dạng YYYY-MM-DD.');
        return;
      }

      const session = beginLedgerSession(token);
      setEffectiveState({ kind: 'loading' });
      try {
        const res = await fetchEffectiveSettlementThreshold(acct, date);
        if (!isCurrentSession(session)) return;
        setEffectiveState({
          kind: 'result',
          item: res.item,
          correlationId: res.correlationId,
          onDate: date,
        });
      } catch (err) {
        if (!isCurrentSession(session)) return;
        if (err instanceof SettlementThresholdError) {
          if (err.kind === 'session' || err.kind === 'stale-session') {
            onSessionInvalid(session, err.correlationId);
            return;
          }
          setEffectiveState({
            kind: 'error',
            message: err.message,
            correlationId: err.correlationId,
          });
          return;
        }
        setEffectiveState({
          kind: 'error',
          message: 'Không thể tra cứu ngưỡng hiệu lực.',
          correlationId: null,
        });
      }
    },
    [effAccountId, effDate, onSessionInvalid, token]
  );

  return (
    <div className="space-y-6">
      {feedback.kind === 'success' ? (
        <div
          role="status"
          className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900"
        >
          <p className="font-medium">{feedback.message}</p>
        </div>
      ) : null}

      {feedback.kind === 'error' ? (
        <div
          role="alert"
          className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-900"
        >
          <p className="font-medium">{feedback.message}</p>
          {feedback.correlationId ? (
            <div className="mt-1">
              <CorrelationId value={feedback.correlationId} />
            </div>
          ) : null}
        </div>
      ) : null}

      <div className="grid gap-6 lg:grid-cols-2">
        <section
          aria-labelledby="create-threshold-heading"
          className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs"
        >
          <InfoHint label="Tạo bản nháp" hint="Bản nháp chỉ có hiệu lực khi người khác phê duyệt.">
            <h2 id="create-threshold-heading" className="text-base font-semibold text-slate-900">
              Tạo bản nháp
            </h2>
          </InfoHint>
          <form onSubmit={handleCreateSubmit} className="mt-4 space-y-3" noValidate>
            <div>
              <label
                htmlFor="threshold-account-id"
                className="block text-sm font-medium text-slate-700"
              >
                Tài khoản hãng
              </label>
              <input
                id="threshold-account-id"
                type="text"
                value={carrierAccountId}
                onChange={(e) => setCarrierAccountId(e.target.value)}
                placeholder="11111111-1111-4111-8111-111111111111"
                className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
              />
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="threshold-amount-vnd"
                  className="block text-sm font-medium text-slate-700"
                >
                  Ngưỡng (₫)
                </label>
                <input
                  id="threshold-amount-vnd"
                  type="text"
                  inputMode="numeric"
                  value={minimumRemittanceVnd}
                  onChange={(e) => setMinimumRemittanceVnd(e.target.value)}
                  className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
                />
              </div>

              <div>
                <label
                  htmlFor="threshold-effective-from"
                  className="block text-sm font-medium text-slate-700"
                >
                  Hiệu lực từ
                </label>
                <input
                  id="threshold-effective-from"
                  type="text"
                  value={effectiveFrom}
                  onChange={(e) => setEffectiveFrom(e.target.value)}
                  className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm text-slate-900"
                />
              </div>
            </div>

            <div>
              <label
                htmlFor="threshold-source-ref"
                className="block text-sm font-medium text-slate-700"
              >
                Điều khoản HĐ
              </label>
              <input
                id="threshold-source-ref"
                type="text"
                value={sourceReference}
                onChange={(e) => setSourceReference(e.target.value)}
                placeholder="Ví dụ: Phụ lục 02 Điều 4.1 HĐ GHN-2026"
                className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
              />
            </div>

            {createError ? (
              <p role="alert" className="text-sm font-medium text-rose-700">
                {createError}
              </p>
            ) : null}

            <button
              type="submit"
              disabled={busyAction}
              className="inline-flex items-center justify-center rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
            >
              Lưu bản nháp
            </button>
          </form>
        </section>

        <section
          aria-labelledby="effective-threshold-heading"
          className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs"
        >
          <InfoHint
            label="Ngưỡng hiệu lực"
            hint="Phiên bản đã duyệt gần nhất, có hiệu lực từ ngày tra cứu trở về trước."
          >
            <h2 id="effective-threshold-heading" className="text-base font-semibold text-slate-900">
              Ngưỡng hiệu lực
            </h2>
          </InfoHint>
          <form onSubmit={handleEffectiveLookup} className="mt-4 space-y-3" noValidate>
            <div>
              <label
                htmlFor="effective-account-id"
                className="block text-sm font-medium text-slate-700"
              >
                Tài khoản tra cứu
              </label>
              <input
                id="effective-account-id"
                type="text"
                value={effAccountId}
                onChange={(e) => setEffAccountId(e.target.value)}
                placeholder="11111111-1111-4111-8111-111111111111"
                className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
              />
            </div>
            <div>
              <label
                htmlFor="effective-on-date"
                className="block text-sm font-medium text-slate-700"
              >
                Ngày áp dụng
              </label>
              <input
                id="effective-on-date"
                type="text"
                value={effDate}
                onChange={(e) => setEffDate(e.target.value)}
                className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm text-slate-900"
              />
            </div>
            {effValidation ? (
              <p role="alert" className="text-sm font-medium text-rose-700">
                {effValidation}
              </p>
            ) : null}
            <button
              type="submit"
              disabled={effectiveState.kind === 'loading'}
              className="inline-flex items-center justify-center rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-900 hover:bg-slate-50 disabled:opacity-50"
            >
              Tra cứu ngưỡng
            </button>
          </form>

          {effectiveState.kind === 'result' ? (
            <div className="mt-4 rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm">
              {effectiveState.item ? (
                <>
                  <p className="font-semibold text-slate-900">
                    Đang áp dụng v{effectiveState.item.version}:{' '}
                    {formatVnd(effectiveState.item.minimum_remittance_vnd)}
                  </p>
                  <p className="mt-1 text-xs text-slate-600">
                    Từ {effectiveState.item.effective_from} · {effectiveState.item.source_reference}
                  </p>
                </>
              ) : (
                <p className="text-slate-700">
                  Chưa có ngưỡng hiệu lực ngày {effectiveState.onDate}.
                </p>
              )}
            </div>
          ) : null}

          {effectiveState.kind === 'error' ? (
            <p role="alert" className="mt-3 text-sm font-medium text-rose-700">
              {effectiveState.message}
            </p>
          ) : null}
        </section>
      </div>

      <section
        aria-labelledby="threshold-versions-heading"
        className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs"
      >
        <div className="flex flex-wrap items-end justify-between gap-4 border-b border-slate-200 pb-4">
          <div>
            <InfoHint label="Phiên bản" hint="Theo tài khoản hãng, phiên bản mới nhất trước.">
              <h2
                id="threshold-versions-heading"
                className="text-base font-semibold text-slate-900"
              >
                Phiên bản
              </h2>
            </InfoHint>
          </div>
          <form
            onSubmit={handleFilterSubmit}
            className="flex flex-wrap items-center gap-2"
            noValidate
          >
            <label htmlFor="filter-threshold-account" className="sr-only">
              Lọc theo mã tài khoản hãng
            </label>
            <input
              id="filter-threshold-account"
              type="text"
              value={accountFilter}
              onChange={(e) => setAccountFilter(e.target.value)}
              placeholder="Mã tài khoản hãng"
              className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs text-slate-900"
            />
            <button
              type="submit"
              className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50"
            >
              Lọc phiên bản
            </button>
          </form>
        </div>

        {filterError ? (
          <p role="alert" className="mt-3 text-sm font-medium text-rose-700">
            {filterError}
          </p>
        ) : null}

        {listState.kind === 'loading' ? (
          <div className="mt-4">
            <LoadingPanel label="Đang tải phiên bản ngưỡng…" />
          </div>
        ) : null}

        {listState.kind === 'forbidden' ? (
          <div className="mt-4">
            <ForbiddenPanel
              message="Vai trò của bạn chưa được cấp quyền xem chính sách ngưỡng chuyển khoản."
              correlationId={listState.correlationId}
              links={FORBIDDEN_LINKS}
            />
          </div>
        ) : null}

        {listState.kind === 'error' ? (
          <div className="mt-4">
            <ErrorPanel
              title="Không thể tải danh sách ngưỡng chuyển khoản"
              error={{ message: listState.message, correlationId: listState.correlationId }}
              onRetry={triggerReload}
            />
          </div>
        ) : null}

        {listState.kind === 'ready' ? (
          <div className="mt-4 space-y-3">
            {listState.items.length === 0 ? (
              <div data-testid="thresholds-empty" className="flex flex-wrap items-center gap-3">
                <p className="text-sm text-slate-600">Chưa có ngưỡng chuyển khoản.</p>
                <a href="#threshold-account-id" className="btn-secondary">
                  Tạo bản nháp
                </a>
              </div>
            ) : (
              <div className="overflow-x-auto rounded-lg border border-slate-200">
                <table className="min-w-max w-full divide-y divide-slate-200 text-sm">
                  <thead className="bg-slate-50 text-left text-xs font-semibold text-slate-600">
                    <tr>
                      <th className="px-3 py-2">Phiên bản</th>
                      <th className="px-3 py-2">Trạng thái</th>
                      <th className="px-3 py-2">Tài khoản hãng</th>
                      <th className="px-3 py-2 text-right">Ngưỡng</th>
                      <th className="px-3 py-2">Hiệu lực từ</th>
                      <th className="px-3 py-2">Điều khoản HĐ</th>
                      <th className="px-3 py-2">Thao tác</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 bg-white">
                    {listState.items.map((item) => (
                      <tr key={item.id}>
                        <td className="px-3 py-2 font-mono text-xs font-semibold text-slate-900">
                          v{item.version}
                        </td>
                        <td className="px-3 py-2">
                          <span
                            className={`inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium ${
                              item.status === 'APPROVED'
                                ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                                : 'border-amber-200 bg-amber-50 text-amber-800'
                            }`}
                          >
                            {item.status}
                          </span>
                        </td>
                        <td className="px-3 py-2 font-mono text-xs text-slate-700">
                          {item.carrier_account_id}
                        </td>
                        <td className="px-3 py-2 text-right font-semibold tabular-nums text-slate-900">
                          {formatVnd(item.minimum_remittance_vnd)}
                        </td>
                        <td className="px-3 py-2 font-mono text-xs text-slate-700">
                          {item.effective_from}
                        </td>
                        <td className="px-3 py-2 text-xs text-slate-700">
                          {item.source_reference}
                        </td>
                        <td className="px-3 py-2">
                          {item.status === 'DRAFT' ? (
                            <button
                              type="button"
                              disabled={busyAction}
                              onClick={() => {
                                void handleApprove(item.id);
                              }}
                              className="rounded-lg border border-slate-900 bg-slate-900 px-2.5 py-1 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
                            >
                              Phê duyệt
                            </button>
                          ) : (
                            <span className="text-xs text-slate-500">Đã khóa bất biến</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        ) : null}
      </section>
    </div>
  );
}

export function SettlementThresholdsPanel() {
  return (
    <SessionScreen
      title="Ngưỡng chuyển khoản"
      navigation={
        <div className="flex flex-wrap items-center gap-2">
          {/* AC-SET-02-13: the account-level BR-MIS-01 notice stays visible; details sit in the toggle. */}
          <p role="note" className="text-meta text-(--text-secondary)">
            Áp dụng theo tài khoản hãng
          </p>
          <InfoHint
            label="Cách áp dụng"
            hint="Kiểm tra một lần theo tài khoản hãng, trên tổng đợt cộng số dư chuyển kỳ. 0 ₫ = không giữ lại."
          />
        </div>
      }
    >
      {(token, onSessionInvalid) => (
        <SettlementThresholdsContent token={token} onSessionInvalid={onSessionInvalid} />
      )}
    </SessionScreen>
  );
}
