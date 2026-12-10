'use client';

import type { SettlementThreshold } from '@shipde/contracts';
import { BadgeCheck, Banknote, Info } from 'lucide-react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { CorrelationId } from '@/components/notifications/StatePanels';
import { EmptyState } from '@/components/ui/EmptyState';
import { FilterBar } from '@/components/ui/FilterBar';
import { SectionCard } from '@/components/ui/SectionCard';
import { StatCard } from '@/components/ui/StatCard';
import { StatusBadge } from '@/components/ui/StatusBadge';
import {
  type AccountOptionsState,
  CarrierAccountField,
  useCarrierAccountOptions,
} from '@/features/carriers/accounts/CarrierAccountPicker';
import type { CarrierAccountOption } from '@/features/carriers/accounts/options-api';
import { CARRIER_LABEL } from '@/features/claim-policies/labels';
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

const INPUT = 'modern-input block min-h-10 w-full min-w-0 px-3 py-2 text-sm';
const LABEL = 'block text-sm font-medium text-(--text-primary)';

function namedAccounts(options: CarrierAccountOption[]) {
  const labels = options.map((option) => `${CARRIER_LABEL[option.carrier_code]} · ${option.alias}`);
  const seen = new Map<string, number>();
  return options.map((option, index) => {
    const label = labels[index];
    const n = (seen.get(label) ?? 0) + 1;
    seen.set(label, n);
    return {
      id: option.id,
      label:
        labels.indexOf(label) === labels.lastIndexOf(label) ? label : `${label} (tài khoản ${n})`,
    };
  });
}

function ThresholdAccountField({
  state,
  id,
  value,
  onChange,
  emptyLabel,
}: {
  state: AccountOptionsState;
  id: string;
  value: string;
  onChange: (value: string) => void;
  emptyLabel?: string;
}) {
  const failed = state.kind !== 'ok' && state.kind !== 'loading' ? state : null;
  const fieldState: AccountOptionsState =
    state.kind === 'ok' && value && !state.options.some((o) => o.id === value)
      ? {
          kind: 'ok',
          options: [...state.options, { id: value, label: 'Tài khoản ngoài danh sách' }],
        }
      : failed
        ? { ...failed, correlationId: null }
        : state;
  return (
    <>
      <CarrierAccountField
        state={fieldState}
        id={id}
        value={value}
        onChange={onChange}
        emptyLabel={emptyLabel}
        placeholder="Nhập mã tài khoản hãng"
        className={INPUT}
      />
      <CorrelationId disclosure value={failed?.correlationId ?? null} />
    </>
  );
}

function ThresholdCell({
  label,
  value,
  children,
  money = false,
}: {
  label: string;
  value?: string;
  children?: React.ReactNode;
  money?: boolean;
}) {
  return (
    <td
      role="cell"
      className={`min-w-0 px-3 py-2 max-lg:grid max-lg:grid-cols-2 max-lg:items-start max-lg:gap-2 ${money ? 'text-right font-semibold tabular-nums' : ''}`}
    >
      <span
        aria-hidden="true"
        className="clamp-2 text-left text-xs text-(--text-secondary) lg:hidden!"
      >
        {label}
      </span>
      <div className="min-w-0 max-lg:text-right">
        {value !== undefined ? (
          <span className="block truncate" title={value}>
            {value}
          </span>
        ) : (
          children
        )}
      </div>
    </td>
  );
}

const COLUMNS = [
  'Phiên bản',
  'Trạng thái',
  'Tài khoản hãng',
  'Ngưỡng',
  'Hiệu lực từ',
  'Điều khoản HĐ',
  'Thao tác',
];

function ThresholdVersions({
  items,
  accounts,
  busy,
  onApprove,
}: {
  items: SettlementThreshold[];
  accounts: AccountOptionsState;
  busy: boolean;
  onApprove: (id: string) => void;
}) {
  const known = new Map(accounts.kind === 'ok' ? accounts.options.map((o) => [o.id, o.label]) : []);
  const unnamed = [...new Set(items.map((item) => item.carrier_account_id.toLowerCase()))].filter(
    (id) => !known.has(id)
  );
  return (
    <table role="table" className="block w-full text-left text-sm lg:table lg:table-fixed">
      <caption className="sr-only">Các phiên bản ngưỡng chuyển khoản</caption>
      <thead role="rowgroup" className="max-lg:sr-only">
        <tr role="row" className="text-xs text-(--text-secondary)">
          {COLUMNS.map((label, index) => (
            <th
              key={label}
              role="columnheader"
              scope="col"
              className={`px-3 py-2 font-medium ${index === 3 ? 'text-right' : ''}`}
            >
              {label}
            </th>
          ))}
        </tr>
      </thead>
      <tbody role="rowgroup" className="block space-y-3 lg:table-row-group lg:space-y-0">
        {items.map((item) => {
          const approved = item.status === 'APPROVED';
          const accountId = item.carrier_account_id.toLowerCase();
          const account =
            known.get(accountId) ?? `Tài khoản hãng ${unnamed.indexOf(accountId) + 1}`;
          return (
            <tr
              role="row"
              key={item.id}
              className="block rounded-lg border border-(--border-subtle) lg:table-row lg:rounded-none lg:border-x-0 lg:border-b-0"
            >
              <ThresholdCell label="Phiên bản" value={`v${item.version}`} />
              <ThresholdCell label="Trạng thái">
                <StatusBadge
                  tone={approved ? 'ok' : 'warn'}
                  label={approved ? 'Đã duyệt' : 'Bản nháp'}
                />
              </ThresholdCell>
              <ThresholdCell label="Tài khoản hãng" value={account} />
              <ThresholdCell label="Ngưỡng" money value={formatVnd(item.minimum_remittance_vnd)} />
              <ThresholdCell label="Hiệu lực từ" value={item.effective_from} />
              <ThresholdCell label="Điều khoản HĐ" value={item.source_reference} />
              <ThresholdCell label="Thao tác">
                {approved ? (
                  <span className="clamp-2 text-xs text-(--text-muted)" title="Đã khóa bất biến">
                    Đã khóa bất biến
                  </span>
                ) : (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => onApprove(item.id)}
                    aria-label="Phê duyệt"
                    title="Phê duyệt"
                    className="btn-secondary size-11 justify-center p-0!"
                  >
                    <BadgeCheck aria-hidden="true" size={18} />
                  </button>
                )}
              </ThresholdCell>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

type ListState =
  | { kind: 'loading' }
  | { kind: 'forbidden'; correlationId: string | null }
  | { kind: 'error'; message: string; correlationId: string | null }
  | { kind: 'ready'; items: SettlementThreshold[]; correlationId: string };

/**
 * URL parameters: the version list filter (sent to the API as `carrier_account_id`) and the
 * effective lookup (account and day). Invalid values open as empty; other parameters are kept.
 */
const LIST_PARAM = 'carrier_account_id';
const LOOKUP_ACCOUNT_PARAM = 'effective_account_id';
const LOOKUP_DATE_PARAM = 'effective_on';
const DEFAULT_LOOKUP_DATE = '2026-12-06';

function urlState(search: string) {
  const params = new URLSearchParams(search);
  const uuid = (key: string) => {
    const value = params.get(key)?.trim() ?? '';
    return isUuid(value) ? value : '';
  };
  const day = params.get(LOOKUP_DATE_PARAM)?.trim() ?? '';
  return {
    account: uuid(LIST_PARAM),
    lookupAccount: uuid(LOOKUP_ACCOUNT_PARAM),
    lookupDate: isValidCalendarDate(day) ? day : '',
  };
}

/** Pushes one history entry with `values` set (empty ones removed), keeping other parameters. */
function pushUrl(values: Record<string, string>) {
  const url = new URL(window.location.href);
  for (const [key, value] of Object.entries(values)) {
    if (value) url.searchParams.set(key, value);
    else url.searchParams.delete(key);
  }
  if (url.href !== window.location.href) window.history.pushState(null, '', url);
}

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
  const searchParams = useSearchParams();
  const accounts = useCarrierAccountOptions(token, undefined, namedAccounts);
  const [initial] = useState(() => urlState(searchParams?.toString() ?? ''));
  const [listState, setListState] = useState<ListState>({ kind: 'loading' });
  const [accountFilter, setAccountFilter] = useState(initial.account);
  const [filterError, setFilterError] = useState<string | null>(null);
  const [appliedAccountFilter, setAppliedAccountFilter] = useState<string | undefined>(
    initial.account || undefined
  );
  // The applied list filter waiting for an answer ('' = none). Keyed by value, so an answer after
  // "Thử lại" (same filter, new request) still writes the URL; a refused filter never does.
  const pendingListUrl = useRef<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);

  const [carrierAccountId, setCarrierAccountId] = useState('');
  const [minimumRemittanceVnd, setMinimumRemittanceVnd] = useState('500000');
  const [sourceReference, setSourceReference] = useState('');
  const [effectiveFrom, setEffectiveFrom] = useState('2026-12-06');
  const [createError, setCreateError] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState(false);
  const [feedback, setFeedback] = useState<ActionFeedback>({ kind: 'none' });

  const [effAccountId, setEffAccountId] = useState(initial.lookupAccount);
  const [effDate, setEffDate] = useState(initial.lookupDate || DEFAULT_LOOKUP_DATE);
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
        if (pendingListUrl.current === (appliedAccountFilter ?? '')) {
          pendingListUrl.current = null;
          pushUrl({ [LIST_PARAM]: appliedAccountFilter ?? '' });
        }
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

  const applyListFilter = useCallback((value: string) => {
    pendingListUrl.current = value;
    setListState({ kind: 'loading' });
    setAppliedAccountFilter(value || undefined);
    setReloadTick((n) => n + 1);
  }, []);

  const handleFilterSubmit = useCallback(
    (e: React.FormEvent) => {
      e.preventDefault();
      setFilterError(null);
      const trimmed = accountFilter.trim();
      if (trimmed && !isUuid(trimmed)) {
        setFilterError('Hãy chọn tài khoản hãng để lọc hoặc nhập mã tài khoản hợp lệ.');
        return;
      }
      applyListFilter(trimmed);
    },
    [accountFilter, applyListFilter]
  );

  const clearListFilter = useCallback(() => {
    setFilterError(null);
    setAccountFilter('');
    applyListFilter('');
  }, [applyListFilter]);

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

  // Each lookup gets a number; only the newest one may render or write the URL.
  const lookupSeq = useRef(0);
  const runLookup = useCallback(
    async (acct: string, date: string, record: boolean) => {
      const seq = ++lookupSeq.current;
      const session = beginLedgerSession(token);
      setEffectiveState({ kind: 'loading' });
      try {
        const res = await fetchEffectiveSettlementThreshold(acct, date);
        if (seq !== lookupSeq.current || !isCurrentSession(session)) return;
        if (record) pushUrl({ [LOOKUP_ACCOUNT_PARAM]: acct, [LOOKUP_DATE_PARAM]: date });
        setEffectiveState({
          kind: 'result',
          item: res.item,
          correlationId: res.correlationId,
          onDate: date,
        });
      } catch (err) {
        if (seq !== lookupSeq.current || !isCurrentSession(session)) return;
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
    [onSessionInvalid, token]
  );

  const handleEffectiveLookup = useCallback(
    (e: React.FormEvent) => {
      e.preventDefault();
      setEffValidation(null);
      const acct = effAccountId.trim();
      const date = effDate.trim();
      if (!isUuid(acct)) {
        setEffValidation('Hãy chọn tài khoản hãng để tra cứu hoặc nhập mã tài khoản hợp lệ.');
        return;
      }
      if (!isValidCalendarDate(date)) {
        setEffValidation('Ngày tra cứu phải là ngày lịch hợp lệ dạng YYYY-MM-DD.');
        return;
      }
      void runLookup(acct, date, true);
    },
    [effAccountId, effDate, runLookup]
  );

  // Open with the lookup from the URL, and let Back/Forward restore both the filter and lookup.
  const restoreLookup = useCallback(
    (state: ReturnType<typeof urlState>) => {
      setEffValidation(null);
      setEffAccountId(state.lookupAccount);
      setEffDate(state.lookupDate || DEFAULT_LOOKUP_DATE);
      if (state.lookupAccount && state.lookupDate) {
        void runLookup(state.lookupAccount, state.lookupDate, false);
      } else {
        lookupSeq.current += 1;
        setEffectiveState({ kind: 'idle' });
      }
    },
    [runLookup]
  );
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current) return;
    opened.current = true;
    if (!initial.lookupAccount || !initial.lookupDate) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial lookup fetch from the URL
    restoreLookup(initial);
  }, [initial, restoreLookup]);
  useEffect(() => {
    const restore = () => {
      const state = urlState(window.location.search);
      pendingListUrl.current = null;
      setFilterError(null);
      setAccountFilter(state.account);
      setListState({ kind: 'loading' });
      setAppliedAccountFilter(state.account || undefined);
      setReloadTick((n) => n + 1);
      restoreLookup(state);
    };
    window.addEventListener('popstate', restore);
    return () => window.removeEventListener('popstate', restore);
  }, [restoreLookup]);

  const visible = listState.kind === 'ready' ? listState.items : [];
  const approvedCount = visible.filter((item) => item.status === 'APPROVED').length;
  const draftCount = visible.length - approvedCount;

  return (
    <div className="space-y-4">
      {feedback.kind === 'success' && (
        <SectionCard>
          <p role="status" className="font-medium text-(--status-ok-text)">
            {feedback.message}
          </p>
        </SectionCard>
      )}

      {feedback.kind === 'error' && (
        <SectionCard>
          <EmptyState kind="error" variant="plain" title={feedback.message} />
          <CorrelationId disclosure value={feedback.correlationId} />
        </SectionCard>
      )}

      <div className="grid items-start gap-4 lg:grid-cols-2">
        <SectionCard
          title="Tạo bản nháp"
          description="Bản nháp chỉ có hiệu lực khi người khác phê duyệt."
        >
          <form onSubmit={handleCreateSubmit} className="space-y-3" noValidate>
            <div>
              <label htmlFor="threshold-account-id" className={LABEL}>
                Tài khoản hãng
              </label>
              <ThresholdAccountField
                state={accounts}
                id="threshold-account-id"
                value={carrierAccountId}
                onChange={setCarrierAccountId}
              />
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor="threshold-amount-vnd" className={LABEL}>
                  Ngưỡng (₫)
                </label>
                <input
                  id="threshold-amount-vnd"
                  type="text"
                  inputMode="numeric"
                  value={minimumRemittanceVnd}
                  onChange={(e) => setMinimumRemittanceVnd(e.target.value)}
                  className={`${INPUT} text-right tabular-nums`}
                />
              </div>

              <div>
                <label htmlFor="threshold-effective-from" className={LABEL}>
                  Hiệu lực từ
                </label>
                <input
                  id="threshold-effective-from"
                  type="text"
                  value={effectiveFrom}
                  onChange={(e) => setEffectiveFrom(e.target.value)}
                  className={`${INPUT} tabular-nums`}
                />
              </div>
            </div>

            <div>
              <label htmlFor="threshold-source-ref" className={LABEL}>
                Điều khoản HĐ
              </label>
              <input
                id="threshold-source-ref"
                type="text"
                value={sourceReference}
                onChange={(e) => setSourceReference(e.target.value)}
                placeholder="Ví dụ: Phụ lục 02 Điều 4.1 HĐ GHN-2026"
                className={INPUT}
              />
            </div>

            {createError ? (
              <p role="alert" className="text-sm font-medium text-(--status-risk-text)">
                {createError}
              </p>
            ) : null}

            <button type="submit" disabled={busyAction} className="btn-primary">
              Lưu bản nháp
            </button>
          </form>
        </SectionCard>

        <SectionCard
          title="Ngưỡng hiệu lực"
          description="Xem phiên bản đã duyệt gần nhất có hiệu lực vào ngày tra cứu."
        >
          <form onSubmit={handleEffectiveLookup} className="space-y-3" noValidate>
            <div>
              <label htmlFor="effective-account-id" className={LABEL}>
                Tài khoản tra cứu
              </label>
              <ThresholdAccountField
                state={accounts}
                id="effective-account-id"
                value={effAccountId}
                onChange={setEffAccountId}
              />
            </div>
            <div>
              <label htmlFor="effective-on-date" className={LABEL}>
                Ngày áp dụng
              </label>
              <input
                id="effective-on-date"
                type="text"
                value={effDate}
                onChange={(e) => setEffDate(e.target.value)}
                className={`${INPUT} tabular-nums`}
              />
            </div>
            {effValidation ? (
              <p role="alert" className="text-sm font-medium text-(--status-risk-text)">
                {effValidation}
              </p>
            ) : null}
            <button
              type="submit"
              disabled={effectiveState.kind === 'loading'}
              className="btn-secondary"
            >
              Tra cứu ngưỡng
            </button>
          </form>

          {effectiveState.kind === 'result' &&
            (effectiveState.item ? (
              <div className="mt-4 border-t border-(--border-subtle) pt-3 text-sm">
                <p className="font-semibold">
                  Đang áp dụng v{effectiveState.item.version}:{' '}
                  <span className="tabular-nums">
                    {formatVnd(effectiveState.item.minimum_remittance_vnd)}
                  </span>
                </p>
                <p
                  className="clamp-2 wrap-anywhere text-xs text-(--text-secondary)"
                  title={`Từ ${effectiveState.item.effective_from} · ${effectiveState.item.source_reference}`}
                >
                  Từ {effectiveState.item.effective_from} · {effectiveState.item.source_reference}
                </p>
              </div>
            ) : (
              <EmptyState
                variant="plain"
                title={`Chưa có ngưỡng hiệu lực ngày ${effectiveState.onDate}.`}
              />
            ))}
          {effectiveState.kind === 'error' && (
            <>
              <EmptyState kind="error" variant="plain" title={effectiveState.message} />
              <CorrelationId disclosure value={effectiveState.correlationId} />
            </>
          )}
        </SectionCard>
      </div>

      {listState.kind === 'ready' && (
        <div className="grid gap-3 sm:grid-cols-3">
          <StatCard
            label="Phiên bản đang hiển thị"
            value={visible.length}
            tone={visible.length ? 'info' : 'neutral'}
          />
          <StatCard
            label="Bản nháp đang hiển thị"
            value={draftCount}
            tone={draftCount ? 'warn' : 'neutral'}
          />
          <StatCard
            label="Đã duyệt đang hiển thị"
            value={approvedCount}
            tone={approvedCount ? 'ok' : 'neutral'}
          />
        </div>
      )}

      <SectionCard title="Phiên bản" description="Các phiên bản mới nhất theo tài khoản hãng.">
        <div className="space-y-4">
          <FilterBar
            label="Lọc danh sách phiên bản"
            idPrefix="settlement-thresholds"
            fields={[]}
            onChange={() => {}}
            onClear={clearListFilter}
            onSubmit={handleFilterSubmit}
          >
            <div className="min-w-0 flex-1 basis-48 space-y-1">
              <label htmlFor="filter-threshold-account" className={LABEL}>
                Lọc theo tài khoản hãng
              </label>
              <ThresholdAccountField
                state={accounts}
                id="filter-threshold-account"
                value={accountFilter}
                onChange={setAccountFilter}
                emptyLabel="Tất cả tài khoản"
              />
            </div>
            <button type="submit" className="btn-secondary">
              Lọc phiên bản
            </button>
            {(accountFilter || appliedAccountFilter) && (
              <button type="button" onClick={clearListFilter} className="btn-secondary">
                Xóa bộ lọc
              </button>
            )}
          </FilterBar>

          {filterError && (
            <p role="alert" className="text-sm font-medium text-(--status-risk-text)">
              {filterError}
            </p>
          )}
          {listState.kind === 'loading' && (
            <p role="status" className="text-sm text-(--text-secondary)">
              Đang tải phiên bản ngưỡng…
            </p>
          )}
          {listState.kind === 'forbidden' && (
            <>
              <EmptyState
                variant="plain"
                kind="forbidden"
                testId="state-forbidden"
                title="Bạn không có quyền xem nội dung này (403)"
                description="Vai trò của bạn chưa được cấp quyền xem chính sách ngưỡng chuyển khoản."
                action={
                  <div className="flex flex-wrap justify-center gap-2">
                    {FORBIDDEN_LINKS.map(({ href, label }) => (
                      <Link key={href} href={href} className="btn-secondary">
                        {label}
                      </Link>
                    ))}
                  </div>
                }
              />
              <CorrelationId disclosure value={listState.correlationId} />
            </>
          )}
          {listState.kind === 'error' && (
            <>
              <EmptyState
                variant="plain"
                kind="error"
                testId="state-error"
                title="Không thể tải danh sách ngưỡng chuyển khoản"
                description={listState.message}
                action={
                  <button type="button" className="btn-secondary" onClick={triggerReload}>
                    Thử lại
                  </button>
                }
              />
              <CorrelationId disclosure value={listState.correlationId} />
            </>
          )}
          {listState.kind === 'ready' &&
            (visible.length ? (
              <ThresholdVersions
                items={visible}
                accounts={accounts}
                busy={busyAction}
                onApprove={(id) => void handleApprove(id)}
              />
            ) : (
              <EmptyState
                variant="plain"
                title="Chưa có ngưỡng chuyển khoản."
                testId="thresholds-empty"
                action={
                  <a href="#threshold-account-id" className="btn-secondary">
                    Tạo bản nháp
                  </a>
                }
              />
            ))}
        </div>
      </SectionCard>
    </div>
  );
}

export function SettlementThresholdsPanel() {
  return (
    <SessionScreen
      title="Ngưỡng chuyển khoản"
      headerIcon={Banknote}
      discloseReference
      navigation={
        <p
          role="note"
          title="Kiểm tra một lần theo tài khoản hãng, trên tổng đợt cộng số dư chuyển kỳ. Ngưỡng 0 ₫ nghĩa là không giữ lại."
          className="inline-flex items-center gap-1.5 text-xs text-(--text-secondary)"
        >
          <Info aria-hidden="true" className="h-3.5 w-3.5" />
          Áp dụng theo tài khoản hãng
        </p>
      }
    >
      {(token, onSessionInvalid) => (
        <SettlementThresholdsContent token={token} onSessionInvalid={onSessionInvalid} />
      )}
    </SessionScreen>
  );
}
