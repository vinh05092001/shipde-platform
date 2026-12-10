'use client';

import type { BankAllocationList, BankAllocationReversalInput } from '@shipde/contracts';
import { useCallback, useRef, useState } from 'react';
import {
  CorrelationId,
  ErrorPanel,
  ForbiddenPanel,
  LoadingPanel,
} from '@/components/notifications/StatePanels';
import { isUuid } from '@/features/cod-ledger/cod-ledger-api';
import {
  CapabilityOffPanel,
  type CapabilityOff,
} from '@/features/shop-entitlements/capability-off';
import { type SessionInvalid, SessionScreen } from '@/features/cod-ledger/SessionScreen';
import { beginLedgerSession, isCurrentSession } from '@/features/cod-ledger/session-end';
import { formatVnd } from '@/features/finding-cases/case-labels';
import {
  BankAllocationError,
  type BankAllocationSelector,
  BATCH_REF_RE,
  buildBankAllocationInput,
  buildReversalInput,
  createBankAllocation,
  fetchBankAllocations,
  reverseBankAllocation,
} from './bank-allocations-api';
import { tabsTriggerVariants } from '@/components/ui/tabs';

const SEGMENT_TAB = tabsTriggerVariants({ variant: 'segmented' });

const FORBIDDEN_LINKS = [
  { href: '/reconciliation/settlement-batches', label: 'Về đợt đối soát' },
  { href: '/dashboard', label: 'Về trang tổng quan' },
];

type ListState =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'forbidden'; correlationId: string | null }
  | { kind: 'capability-off'; capability: CapabilityOff | null; correlationId: string | null }
  | { kind: 'error'; message: string; correlationId: string | null }
  | { kind: 'ready'; list: BankAllocationList; correlationId: string };

type ActionFeedback =
  | { kind: 'none' }
  | { kind: 'success'; message: string; correlationId: string }
  | { kind: 'error'; message: string; correlationId: string | null };

type FieldId =
  | 'alloc-line-id'
  | 'alloc-account-id'
  | 'alloc-batch-ref'
  | 'alloc-amount-vnd'
  | 'query-line-id'
  | 'query-account-id'
  | 'query-batch-ref';

function BankAllocationsContent({
  token,
  onSessionInvalid,
}: {
  token: string;
  onSessionInvalid: SessionInvalid;
}) {
  const [selectorMode, setSelectorMode] = useState<'line' | 'batch'>('line');
  const [queryLineId, setQueryLineId] = useState('');
  const [queryAccountId, setQueryAccountId] = useState('');
  const [queryBatchRef, setQueryBatchRef] = useState('');
  const [queryError, setQueryError] = useState<string | null>(null);
  const [listState, setListState] = useState<ListState>({ kind: 'idle' });
  const lastSelectorRef = useRef<BankAllocationSelector | null>(null);

  const [allocLineId, setAllocLineId] = useState('');
  const [allocAccountId, setAllocAccountId] = useState('');
  const [allocBatchRef, setAllocBatchRef] = useState('');
  const [allocAmountVnd, setAllocAmountVnd] = useState('');
  const [allocFormError, setAllocFormError] = useState<string | null>(null);
  const [reversingId, setReversingId] = useState<string | null>(null);
  const [revReasonCode, setRevReasonCode] =
    useState<BankAllocationReversalInput['reason_code']>('WRONG_AMOUNT');
  const [revNote, setRevNote] = useState('');
  const [revError, setRevError] = useState<string | null>(null);

  const [busyAction, setBusyAction] = useState(false);
  const [feedback, setFeedback] = useState<ActionFeedback>({ kind: 'none' });
  const abortRef = useRef<AbortController | null>(null);
  // Input id of the field a rejected submit is about (aria-invalid + focus target).
  const [invalidField, setInvalidField] = useState<FieldId | null>(null);
  const fieldRefs: Record<FieldId, React.RefObject<HTMLInputElement | null>> = {
    'alloc-line-id': useRef<HTMLInputElement>(null),
    'alloc-account-id': useRef<HTMLInputElement>(null),
    'alloc-batch-ref': useRef<HTMLInputElement>(null),
    'alloc-amount-vnd': useRef<HTMLInputElement>(null),
    'query-line-id': useRef<HTMLInputElement>(null),
    'query-account-id': useRef<HTMLInputElement>(null),
    'query-batch-ref': useRef<HTMLInputElement>(null),
  };
  const fieldProps = (id: FieldId, errorId: string) => ({
    id,
    ref: fieldRefs[id],
    'aria-invalid': invalidField === id ? (true as const) : undefined,
    'aria-describedby': invalidField === id ? errorId : undefined,
  });

  const runListQuery = useCallback(
    async (selector: BankAllocationSelector) => {
      abortRef.current?.abort();
      const ctrl = new AbortController();
      abortRef.current = ctrl;
      const session = beginLedgerSession(token);
      lastSelectorRef.current = selector;
      setListState({ kind: 'loading' });

      try {
        const res = await fetchBankAllocations(selector, ctrl.signal);
        if (!isCurrentSession(session)) return;
        setListState({ kind: 'ready', list: res.list, correlationId: res.correlationId });
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        if (!isCurrentSession(session)) return;
        if (err instanceof BankAllocationError) {
          if (err.kind === 'session' || err.kind === 'stale-session') {
            onSessionInvalid(session, err.correlationId);
            return;
          }
          if (err.kind === 'forbidden') {
            setListState({ kind: 'forbidden', correlationId: err.correlationId });
            return;
          }
          if (err.kind === 'capability-off') {
            setListState({
              kind: 'capability-off',
              capability: err.capability,
              correlationId: err.correlationId,
            });
            return;
          }
          setListState({ kind: 'error', message: err.message, correlationId: err.correlationId });
          return;
        }
        setListState({
          kind: 'error',
          message: 'Hệ thống phân bổ sao kê ngân hàng tạm thời không phản hồi.',
          correlationId: null,
        });
      }
    },
    [onSessionInvalid, token]
  );

  const handleQuerySubmit = useCallback(
    (e: React.FormEvent) => {
      e.preventDefault();
      setQueryError(null);
      setInvalidField(null);
      if (selectorMode === 'line') {
        const clean = queryLineId.trim();
        if (!isUuid(clean)) {
          setQueryError('Mã dòng sao kê ngân hàng phải là UUID hợp lệ.');
          setInvalidField('query-line-id');
          fieldRefs['query-line-id'].current?.focus();
          return;
        }
        void runListQuery({ mode: 'line', bankLineId: clean });
      } else {
        const cleanAcct = queryAccountId.trim();
        const cleanRef = queryBatchRef.trim();
        if (!isUuid(cleanAcct)) {
          setQueryError('Mã tài khoản hãng vận chuyển phải là UUID hợp lệ.');
          setInvalidField('query-account-id');
          fieldRefs['query-account-id'].current?.focus();
          return;
        }
        if (!BATCH_REF_RE.test(cleanRef)) {
          setQueryError('Mã đợt đối soát (batch_ref) không hợp lệ.');
          setInvalidField('query-batch-ref');
          fieldRefs['query-batch-ref'].current?.focus();
          return;
        }
        void runListQuery({ mode: 'batch', carrierAccountId: cleanAcct, batchRef: cleanRef });
      }
    },
    [queryAccountId, queryBatchRef, queryLineId, runListQuery, selectorMode]
  );

  const handleAllocateSubmit = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault();
      setAllocFormError(null);
      setInvalidField(null);
      setFeedback({ kind: 'none' });

      const built = buildBankAllocationInput({
        bankLineId: allocLineId,
        carrierAccountId: allocAccountId,
        batchRef: allocBatchRef,
        amountVnd: allocAmountVnd,
      });
      if ('error' in built) {
        setAllocFormError(built.error);
        // Same order as buildBankAllocationInput checks the fields.
        const field: FieldId = !isUuid(allocLineId.trim())
          ? 'alloc-line-id'
          : !isUuid(allocAccountId.trim())
            ? 'alloc-account-id'
            : !BATCH_REF_RE.test(allocBatchRef.trim())
              ? 'alloc-batch-ref'
              : 'alloc-amount-vnd';
        setInvalidField(field);
        fieldRefs[field].current?.focus();
        return;
      }

      const session = beginLedgerSession(token);
      setBusyAction(true);
      try {
        const res = await createBankAllocation(built.input);
        if (!isCurrentSession(session)) return;
        setFeedback({
          kind: 'success',
          message: res.replayed
            ? `Liên kết đã tồn tại sẵn (${formatVnd(res.allocation.amount_vnd)}). Còn lại dòng sao kê: ${formatVnd(res.allocation.line_remaining_vnd)}, còn lại đợt: ${formatVnd(res.allocation.batch_remaining_vnd)}.`
            : `Đã xác nhận phân bổ ${formatVnd(res.allocation.amount_vnd)} vào đợt ${res.allocation.batch_ref}. Còn lại dòng sao kê: ${formatVnd(res.allocation.line_remaining_vnd)}, còn lại đợt: ${formatVnd(res.allocation.batch_remaining_vnd)}.`,
          correlationId: res.correlationId,
        });
        if (lastSelectorRef.current) {
          void runListQuery(lastSelectorRef.current);
        }
      } catch (err) {
        if (!isCurrentSession(session)) return;
        if (err instanceof BankAllocationError) {
          if (err.kind === 'session' || err.kind === 'stale-session') {
            onSessionInvalid(session, err.correlationId);
            return;
          }
          setFeedback({ kind: 'error', message: err.message, correlationId: err.correlationId });
          return;
        }
        setFeedback({
          kind: 'error',
          message: 'Không thể xác nhận phân bổ sao kê.',
          correlationId: null,
        });
      } finally {
        setBusyAction(false);
      }
    },
    [
      allocAccountId,
      allocAmountVnd,
      allocBatchRef,
      allocLineId,
      onSessionInvalid,
      runListQuery,
      token,
    ]
  );

  const handleReverseSubmit = useCallback(
    async (e: React.FormEvent, allocationId: string) => {
      e.preventDefault();
      setRevError(null);
      setFeedback({ kind: 'none' });

      const built = buildReversalInput(revReasonCode, revNote);
      if ('error' in built) {
        setRevError(built.error);
        return;
      }

      const session = beginLedgerSession(token);
      setBusyAction(true);
      try {
        const res = await reverseBankAllocation(allocationId, built.input);
        if (!isCurrentSession(session)) return;
        setFeedback({
          kind: 'success',
          message: `Đã hoàn tác phân bổ ${formatVnd(res.reversal.amount_vnd)} (${res.reversal.reason_code}) và giải phóng số dư cho cả hai phía.`,
          correlationId: res.correlationId,
        });
        setReversingId(null);
        setRevNote('');
        if (lastSelectorRef.current) {
          void runListQuery(lastSelectorRef.current);
        }
      } catch (err) {
        if (!isCurrentSession(session)) return;
        if (err instanceof BankAllocationError) {
          if (err.kind === 'session' || err.kind === 'stale-session') {
            onSessionInvalid(session, err.correlationId);
            return;
          }
          setFeedback({ kind: 'error', message: err.message, correlationId: err.correlationId });
          return;
        }
        setFeedback({
          kind: 'error',
          message: 'Không thể hoàn tác phân bổ.',
          correlationId: null,
        });
      } finally {
        setBusyAction(false);
      }
    },
    [onSessionInvalid, revNote, revReasonCode, runListQuery, token]
  );

  return (
    <div className="space-y-6">
      <div
        role="note"
        className="rounded-lg border border-sky-200 bg-sky-50 px-4 py-3 text-sm text-sky-900"
      >
        Quy tắc BR-BNK-02 / BR-BNK-03: một giao dịch nhận tiền ngân hàng có thể phân bổ cho nhiều
        đợt đối soát và ngược lại; tổng phân bổ không bao giờ vượt quá số tiền giao dịch hay giá trị
        ròng của đợt.
      </div>

      {feedback.kind === 'success' ? (
        <div
          role="status"
          className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900"
        >
          <p className="font-medium">{feedback.message}</p>
          <div className="mt-1">
            <CorrelationId value={feedback.correlationId} />
          </div>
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
          aria-labelledby="create-bank-alloc-heading"
          className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs"
        >
          <h2 id="create-bank-alloc-heading" className="text-base font-semibold text-slate-900">
            Xác nhận phân bổ giao dịch vào đợt đối soát
          </h2>
          <form onSubmit={handleAllocateSubmit} className="mt-4 space-y-3" noValidate>
            <div>
              <label htmlFor="alloc-line-id" className="block text-xs font-medium text-slate-700">
                Mã dòng sao kê ngân hàng (Bank Line UUID)
              </label>
              <input
                {...fieldProps('alloc-line-id', 'bank-alloc-form-error')}
                type="text"
                value={allocLineId}
                onChange={(e) => {
                  setAllocLineId(e.target.value);
                  if (invalidField === 'alloc-line-id') setInvalidField(null);
                }}
                placeholder="11111111-1111-4111-8111-111111111111"
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm text-slate-900"
              />
            </div>
            <div>
              <label
                htmlFor="alloc-account-id"
                className="block text-xs font-medium text-slate-700"
              >
                Mã tài khoản hãng vận chuyển (UUID)
              </label>
              <input
                {...fieldProps('alloc-account-id', 'bank-alloc-form-error')}
                type="text"
                value={allocAccountId}
                onChange={(e) => {
                  setAllocAccountId(e.target.value);
                  if (invalidField === 'alloc-account-id') setInvalidField(null);
                }}
                placeholder="22222222-2222-4222-8222-222222222222"
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm text-slate-900"
              />
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="alloc-batch-ref"
                  className="block text-xs font-medium text-slate-700"
                >
                  Mã đợt đối soát (batch_ref)
                </label>
                <input
                  {...fieldProps('alloc-batch-ref', 'bank-alloc-form-error')}
                  type="text"
                  value={allocBatchRef}
                  onChange={(e) => {
                    setAllocBatchRef(e.target.value);
                    if (invalidField === 'alloc-batch-ref') setInvalidField(null);
                  }}
                  placeholder="BATCH-2026-12"
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm text-slate-900"
                />
              </div>
              <div>
                <label
                  htmlFor="alloc-amount-vnd"
                  className="block text-xs font-medium text-slate-700"
                >
                  Số tiền phân bổ (VND nguyên)
                </label>
                <input
                  {...fieldProps('alloc-amount-vnd', 'bank-alloc-form-error')}
                  type="text"
                  inputMode="numeric"
                  value={allocAmountVnd}
                  onChange={(e) => {
                    setAllocAmountVnd(e.target.value);
                    if (invalidField === 'alloc-amount-vnd') setInvalidField(null);
                  }}
                  placeholder="600000"
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm text-slate-900"
                />
              </div>
            </div>
            {allocFormError ? (
              <p
                id="bank-alloc-form-error"
                role="alert"
                className="text-xs font-medium text-rose-700"
              >
                {allocFormError}
              </p>
            ) : null}
            <button
              type="submit"
              disabled={busyAction}
              className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
            >
              Xác nhận phân bổ
            </button>
          </form>
        </section>

        <section
          aria-labelledby="lookup-bank-alloc-heading"
          className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs"
        >
          <h2 id="lookup-bank-alloc-heading" className="text-base font-semibold text-slate-900">
            Tra cứu các liên kết phân bổ hiện có
          </h2>
          <div
            className="mt-3 inline-flex w-fit max-w-full items-center gap-1 overflow-x-auto rounded-lg border border-border bg-(--bg-subtle) p-1"
            role="tablist"
            aria-label="Chế độ tra cứu"
          >
            <button
              type="button"
              role="tab"
              aria-selected={selectorMode === 'line'}
              onClick={() => setSelectorMode('line')}
              data-state={selectorMode === 'line' ? 'active' : 'inactive'}
              className={SEGMENT_TAB}
            >
              Theo dòng sao kê
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={selectorMode === 'batch'}
              onClick={() => setSelectorMode('batch')}
              data-state={selectorMode === 'batch' ? 'active' : 'inactive'}
              className={SEGMENT_TAB}
            >
              Theo đợt đối soát
            </button>
          </div>

          <form onSubmit={handleQuerySubmit} className="mt-4 space-y-3" noValidate>
            {selectorMode === 'line' ? (
              <div>
                <label htmlFor="query-line-id" className="block text-xs font-medium text-slate-700">
                  Mã dòng sao kê cần xem (UUID)
                </label>
                <input
                  {...fieldProps('query-line-id', 'bank-alloc-query-error')}
                  type="text"
                  value={queryLineId}
                  onChange={(e) => {
                    setQueryLineId(e.target.value);
                    if (invalidField === 'query-line-id') setInvalidField(null);
                  }}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm text-slate-900"
                />
              </div>
            ) : (
              <>
                <div>
                  <label
                    htmlFor="query-account-id"
                    className="block text-xs font-medium text-slate-700"
                  >
                    Mã tài khoản hãng cần xem (UUID)
                  </label>
                  <input
                    {...fieldProps('query-account-id', 'bank-alloc-query-error')}
                    type="text"
                    value={queryAccountId}
                    onChange={(e) => {
                      setQueryAccountId(e.target.value);
                      if (invalidField === 'query-account-id') setInvalidField(null);
                    }}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm text-slate-900"
                  />
                </div>
                <div>
                  <label
                    htmlFor="query-batch-ref"
                    className="block text-xs font-medium text-slate-700"
                  >
                    Mã đợt đối soát cần xem
                  </label>
                  <input
                    {...fieldProps('query-batch-ref', 'bank-alloc-query-error')}
                    type="text"
                    value={queryBatchRef}
                    onChange={(e) => {
                      setQueryBatchRef(e.target.value);
                      if (invalidField === 'query-batch-ref') setInvalidField(null);
                    }}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm text-slate-900"
                  />
                </div>
              </>
            )}
            {queryError ? (
              <p
                id="bank-alloc-query-error"
                role="alert"
                className="text-xs font-medium text-rose-700"
              >
                {queryError}
              </p>
            ) : null}
            <button
              type="submit"
              disabled={listState.kind === 'loading'}
              className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-900 hover:bg-slate-50 disabled:opacity-50"
            >
              Xem phân bổ
            </button>
          </form>
        </section>
      </div>

      {listState.kind === 'loading' ? (
        <LoadingPanel label="Đang tải danh sách phân bổ và số dư..." />
      ) : null}

      {listState.kind === 'forbidden' ? (
        <ForbiddenPanel
          message="Vai trò của bạn chưa được cấp quyền xem hoặc phân bổ sao kê ngân hàng."
          correlationId={listState.correlationId}
          links={FORBIDDEN_LINKS}
        />
      ) : null}

      {listState.kind === 'capability-off' ? (
        <CapabilityOffPanel
          capability={listState.capability}
          correlationId={listState.correlationId}
          links={FORBIDDEN_LINKS}
        />
      ) : null}

      {listState.kind === 'error' ? (
        <ErrorPanel
          title="Không thể tải danh sách phân bổ"
          error={{ message: listState.message, correlationId: listState.correlationId }}
          onRetry={() => {
            if (lastSelectorRef.current) void runListQuery(lastSelectorRef.current);
          }}
        />
      ) : null}

      {listState.kind === 'ready' ? (
        <section className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 shadow-xs">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
            <h2 className="text-base font-semibold text-slate-900">
              Chi tiết phân bổ ({listState.list.items.length} liên kết)
            </h2>
            <CorrelationId value={listState.correlationId} />
          </div>

          {listState.list.batch?.over_allocated ? (
            <div
              role="alert"
              className="rounded-lg border border-rose-300 bg-rose-50 px-4 py-3 text-sm font-medium text-rose-900"
            >
              Cảnh báo vượt phân bổ (OVER-ALLOCATED): phiên bản bảng kê mới hơn đã giảm giá trị ròng
              của đợt xuống dưới tổng số tiền đã phân bổ. Cần người phê duyệt tài chính hoàn tác
              phần chênh lệch.
            </div>
          ) : null}

          {listState.list.line ? (
            <div className="grid gap-3 sm:grid-cols-3">
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                <p className="text-xs text-slate-600">Tổng tiền giao dịch ngân hàng</p>
                <p className="text-lg font-semibold text-slate-900">
                  {formatVnd(listState.list.line.amount_vnd)}
                </p>
              </div>
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                <p className="text-xs text-slate-600">Đã phân bổ</p>
                <p className="text-lg font-semibold text-slate-900">
                  {formatVnd(listState.list.line.allocated_vnd)}
                </p>
              </div>
              <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3">
                <p className="text-xs text-emerald-800">Số dư còn lại</p>
                <p className="text-lg font-semibold text-emerald-900">
                  {formatVnd(listState.list.line.remaining_vnd)}
                </p>
              </div>
            </div>
          ) : null}

          {listState.list.batch ? (
            <div className="grid gap-3 sm:grid-cols-3">
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                <p className="text-xs text-slate-600">Giá trị ròng đợt đối soát</p>
                <p className="text-lg font-semibold text-slate-900">
                  {formatVnd(listState.list.batch.net_vnd)}
                </p>
              </div>
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                <p className="text-xs text-slate-600">Đã phân bổ vào đợt</p>
                <p className="text-lg font-semibold text-slate-900">
                  {formatVnd(listState.list.batch.allocated_vnd)}
                </p>
              </div>
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                <p className="text-xs text-slate-600">Còn lại của đợt</p>
                <p className="text-lg font-semibold text-slate-900">
                  {formatVnd(listState.list.batch.remaining_vnd)}
                </p>
              </div>
            </div>
          ) : null}

          {listState.list.items.length === 0 ? (
            <p className="text-sm text-slate-600">Chưa có liên kết phân bổ nào đang hoạt động.</p>
          ) : (
            <div className="space-y-3">
              {listState.list.items.map((link) => {
                const isReversing = reversingId === link.id;
                return (
                  <article key={link.id} className="rounded-lg border border-slate-200 p-4">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="text-sm">
                        <p className="font-semibold text-slate-900">
                          {formatVnd(link.amount_vnd)} → Đợt {link.batch_ref}
                        </p>
                        <p className="text-xs text-slate-600">
                          Link ID: <span className="font-mono">{link.id}</span> · Bank Line:{' '}
                          <span className="font-mono">{link.bank_line_id}</span>
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setReversingId(isReversing ? null : link.id);
                          setRevError(null);
                          setRevNote('');
                        }}
                        className="rounded-lg border border-rose-300 bg-rose-50 px-3 py-1.5 text-xs font-medium text-rose-800 hover:bg-rose-100"
                      >
                        {isReversing ? 'Đóng' : 'Hoàn tác phân bổ'}
                      </button>
                    </div>

                    {isReversing ? (
                      <form
                        onSubmit={(e) => {
                          void handleReverseSubmit(e, link.id);
                        }}
                        className="mt-3 space-y-3 border-t border-slate-200 pt-3"
                        noValidate
                      >
                        <div className="grid gap-3 sm:grid-cols-2">
                          <div>
                            <label
                              htmlFor={`rev-reason-${link.id}`}
                              className="block text-xs font-medium text-slate-700"
                            >
                              Mã lý do hoàn tác
                            </label>
                            <select
                              id={`rev-reason-${link.id}`}
                              value={revReasonCode}
                              onChange={(e) =>
                                setRevReasonCode(
                                  e.target.value as BankAllocationReversalInput['reason_code']
                                )
                              }
                              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-900"
                            >
                              <option value="WRONG_AMOUNT">WRONG_AMOUNT — Sai số tiền</option>
                              <option value="WRONG_BATCH">WRONG_BATCH — Nhầm đợt đối soát</option>
                              <option value="WRONG_LINE">WRONG_LINE — Nhầm dòng sao kê</option>
                              <option value="DUPLICATE">DUPLICATE — Phân bổ trùng</option>
                              <option value="OTHER">OTHER — Lý do khác</option>
                            </select>
                          </div>
                          <div>
                            <label
                              htmlFor={`rev-note-${link.id}`}
                              className="block text-xs font-medium text-slate-700"
                            >
                              Ghi chú hoàn tác (bắt buộc)
                            </label>
                            <input
                              id={`rev-note-${link.id}`}
                              type="text"
                              value={revNote}
                              onChange={(e) => setRevNote(e.target.value)}
                              placeholder="Ví dụ: Điều chỉnh theo phiên bản bảng kê rev 2"
                              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm text-slate-900"
                            />
                          </div>
                        </div>
                        {revError ? (
                          <p role="alert" className="text-xs font-medium text-rose-700">
                            {revError}
                          </p>
                        ) : null}
                        <button
                          type="submit"
                          disabled={busyAction}
                          className="rounded-lg bg-rose-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-rose-800 disabled:opacity-50"
                        >
                          Xác nhận hoàn tác
                        </button>
                      </form>
                    ) : null}
                  </article>
                );
              })}
            </div>
          )}
        </section>
      ) : null}
    </div>
  );
}

export function BankAllocationsPanel() {
  return (
    <SessionScreen
      title="Phân bổ sao kê ngân hàng nhiều-nhiều"
      intro="Phân bổ dòng tiền nhận về ngân hàng cho các đợt đối soát hãng vận chuyển theo giới hạn số dư và hỗ trợ hoàn tác có kiểm soát."
    >
      {(token, onSessionInvalid) => (
        <BankAllocationsContent token={token} onSessionInvalid={onSessionInvalid} />
      )}
    </SessionScreen>
  );
}
