'use client';

import type { BankAllocationList, BankAllocationReversalInput } from '@shipde/contracts';
import { useCallback, useRef, useState } from 'react';
import Link from 'next/link';
import {
  AlertTriangle,
  ArrowRightLeft,
  Check,
  CircleCheck,
  FileSearch,
  Files,
  Landmark,
  Lock,
  Search,
  Undo2,
  Wallet,
  X,
} from 'lucide-react';
import { CorrelationId, LoadingPanel } from '@/components/notifications/StatePanels';
import { EmptyState } from '@/components/ui/EmptyState';
import { SectionCard } from '@/components/ui/SectionCard';
import { AllocationResults } from './AllocationResults';
import { clientRequestId, isUuid } from '@/features/cod-ledger/cod-ledger-api';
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

const FORBIDDEN_LINKS = [
  { href: '/reconciliation/settlement-batches', label: 'Về đợt đối soát' },
  { href: '/dashboard', label: 'Về trang tổng quan' },
];

function technicalDetails(value: string | null) {
  return <CorrelationId disclosure value={value} />;
}

const REASONS = {
  WRONG_AMOUNT: 'Sai số tiền',
  WRONG_BATCH: 'Nhầm đợt đối soát',
  WRONG_LINE: 'Nhầm dòng sao kê',
  DUPLICATE: 'Phân bổ trùng',
  OTHER: 'Lý do khác',
} satisfies Record<BankAllocationReversalInput['reason_code'], string>;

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
  const allocationAttempt = useRef<{ input: string; key: string } | null>(null);
  const allocationInFlight = useRef(false);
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

  function handleQuerySubmit(e: React.FormEvent) {
    e.preventDefault();
    setQueryError(null);
    setInvalidField(null);
    if (selectorMode === 'line') {
      const clean = queryLineId.trim();
      if (!isUuid(clean)) {
        setQueryError('Hãy nhập đúng mã dòng từ sao kê ngân hàng.');
        setInvalidField('query-line-id');
        fieldRefs['query-line-id'].current?.focus();
        return;
      }
      void runListQuery({ mode: 'line', bankLineId: clean });
    } else {
      const cleanAcct = queryAccountId.trim();
      const cleanRef = queryBatchRef.trim();
      if (!isUuid(cleanAcct)) {
        setQueryError('Hãy nhập đúng mã tài khoản hãng vận chuyển.');
        setInvalidField('query-account-id');
        fieldRefs['query-account-id'].current?.focus();
        return;
      }
      if (!BATCH_REF_RE.test(cleanRef)) {
        setQueryError('Hãy kiểm tra lại mã đợt đối soát.');
        setInvalidField('query-batch-ref');
        fieldRefs['query-batch-ref'].current?.focus();
        return;
      }
      void runListQuery({ mode: 'batch', carrierAccountId: cleanAcct, batchRef: cleanRef });
    }
  }

  async function handleAllocateSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (allocationInFlight.current) return;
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

    const input = JSON.stringify(built.input);
    const attempt =
      allocationAttempt.current?.input === input
        ? allocationAttempt.current
        : { input, key: clientRequestId() };
    allocationAttempt.current = attempt;
    allocationInFlight.current = true;
    const session = beginLedgerSession(token);
    setBusyAction(true);
    try {
      const res = await createBankAllocation(built.input, attempt.key);
      if (!isCurrentSession(session)) return;
      allocationAttempt.current = null;
      setFeedback({
        kind: 'success',
        message: res.replayed
          ? `Đã nhận kết quả phân bổ ${formatVnd(res.allocation.amount_vnd)} đã ghi trước đó. Tra cứu để xem các khoản phân bổ hiện tại.`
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
      allocationInFlight.current = false;
      setBusyAction(false);
    }
  }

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
          message: `Đã hoàn tác phân bổ ${formatVnd(res.reversal.amount_vnd)} (${REASONS[res.reversal.reason_code]}) và giải phóng số dư cho cả hai phía.`,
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

  function field(id: FieldId, label: string, value: string, update: (value: string) => void) {
    const query = id.startsWith('query-');
    return (
      <div className="min-w-0 flex-1">
        <label htmlFor={id} className="block text-sm font-medium">
          {label}
        </label>
        <input
          {...fieldProps(id, query ? 'bank-alloc-query-error' : 'bank-alloc-form-error')}
          className="modern-input mt-1 w-full min-w-0 rounded-md px-3 py-2 font-mono text-sm"
          inputMode={id === 'alloc-amount-vnd' ? 'numeric' : 'text'}
          autoComplete="off"
          value={value}
          onChange={(event) => {
            update(event.target.value);
            if (invalidField === id) {
              setInvalidField(null);
              if (query) setQueryError(null);
              else setAllocFormError(null);
            }
          }}
        />
      </div>
    );
  }

  function clearQuery() {
    abortRef.current?.abort();
    lastSelectorRef.current = null;
    setListState({ kind: 'idle' });
    setQueryError(null);
    setQueryLineId('');
    setQueryAccountId('');
    setQueryBatchRef('');
    setReversingId(null);
  }

  const ready = listState.kind === 'ready' ? listState.list : null;
  const recoveryLinks = FORBIDDEN_LINKS.map((link) => (
    <Link key={link.href} className="btn-secondary" href={link.href}>
      {link.label}
    </Link>
  ));

  return (
    <div className="grid min-w-0 gap-4">
      <SectionCard
        title="Lập phân bổ"
        icon={ArrowRightLeft}
        description="Một giao dịch có thể trả cho nhiều đợt, và một đợt có thể nhận tiền từ nhiều giao dịch."
      >
        <form onSubmit={handleAllocateSubmit} className="grid gap-4" noValidate>
          <div className="grid gap-4 md:grid-cols-2">
            <fieldset className="grid min-w-0 content-start gap-3">
              <legend className="mb-3 flex items-center gap-2 text-sm font-semibold text-(--text-secondary)">
                <Landmark size={16} aria-hidden="true" /> Giao dịch nhận tiền
              </legend>
              {field('alloc-line-id', 'Mã dòng sao kê ngân hàng', allocLineId, setAllocLineId)}
              {field(
                'alloc-amount-vnd',
                'Số tiền phân bổ (đồng)',
                allocAmountVnd,
                setAllocAmountVnd
              )}
            </fieldset>
            <fieldset className="grid min-w-0 content-start gap-3">
              <legend className="mb-3 flex items-center gap-2 text-sm font-semibold text-(--text-secondary)">
                <Files size={16} aria-hidden="true" /> Đợt nhận phân bổ
              </legend>
              {field(
                'alloc-account-id',
                'Mã tài khoản hãng vận chuyển',
                allocAccountId,
                setAllocAccountId
              )}
              {field('alloc-batch-ref', 'Mã đợt đối soát', allocBatchRef, setAllocBatchRef)}
            </fieldset>
          </div>
          {allocFormError && (
            <p
              id="bank-alloc-form-error"
              role="alert"
              className="text-sm text-(--status-risk-text)"
            >
              {allocFormError}
            </p>
          )}
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-(--border-card) pt-3">
            <p role="note" className="text-sm text-(--text-secondary)">
              Số tiền phân bổ phải nằm trong số dư của cả giao dịch và đợt đối soát.
            </p>
            <button type="submit" className="btn-primary" disabled={busyAction}>
              <Check size={16} aria-hidden="true" /> Xác nhận phân bổ
            </button>
          </div>
        </form>
      </SectionCard>

      {feedback.kind !== 'none' && (
        <div
          className={`flex items-start gap-2 rounded-lg border px-4 py-3 text-sm ${
            feedback.kind === 'success'
              ? 'border-(--status-ok-border) bg-(--status-ok-bg) text-(--status-ok-text)'
              : 'border-(--status-risk-border) bg-(--status-risk-bg) text-(--status-risk-text)'
          }`}
        >
          {feedback.kind === 'success' ? (
            <CircleCheck size={18} aria-hidden="true" className="shrink-0" />
          ) : (
            <AlertTriangle size={18} aria-hidden="true" className="shrink-0" />
          )}
          <div className="min-w-0 space-y-1">
            <p role={feedback.kind === 'success' ? 'status' : 'alert'} className="break-words">
              {feedback.message}
            </p>
            {technicalDetails(feedback.correlationId)}
          </div>
        </div>
      )}

      <SectionCard
        title="Tra cứu phân bổ"
        icon={FileSearch}
        description="Xem các khoản đã xác nhận và số dư của một dòng sao kê hoặc một đợt đối soát."
      >
        <form onSubmit={handleQuerySubmit} className="grid gap-3" noValidate>
          <div className="grid gap-3 md:flex md:items-end">
            <div>
              <label htmlFor="allocation-selector" className="block text-sm font-medium">
                Tra cứu theo
              </label>
              <select
                id="allocation-selector"
                value={selectorMode}
                className="modern-input mt-1 rounded-md px-3 py-2 text-sm"
                onChange={(event) => {
                  setSelectorMode(event.target.value === 'line' ? 'line' : 'batch');
                  if (invalidField?.startsWith('query-')) setInvalidField(null);
                  setQueryError(null);
                }}
              >
                <option value="line">Dòng sao kê</option>
                <option value="batch">Đợt đối soát</option>
              </select>
            </div>
            {selectorMode === 'line' ? (
              field('query-line-id', 'Mã dòng sao kê cần xem', queryLineId, setQueryLineId)
            ) : (
              <>
                {field(
                  'query-account-id',
                  'Mã tài khoản hãng cần xem',
                  queryAccountId,
                  setQueryAccountId
                )}
                {field(
                  'query-batch-ref',
                  'Mã đợt đối soát cần xem',
                  queryBatchRef,
                  setQueryBatchRef
                )}
              </>
            )}
            <button type="submit" className="btn-secondary" disabled={listState.kind === 'loading'}>
              <Search size={16} aria-hidden="true" /> Xem phân bổ
            </button>
          </div>
          {queryError && (
            <p
              id="bank-alloc-query-error"
              role="alert"
              className="text-sm text-(--status-risk-text)"
            >
              {queryError}
            </p>
          )}
        </form>
        {ready && (
          <div className="mt-3 flex flex-wrap items-center gap-3 border-t border-(--border-card) pt-3">
            <span className="filter-chip max-w-full">
              {ready.batch ? 'Đợt đối soát' : 'Dòng sao kê'}
              <span className="truncate font-mono">
                {ready.batch?.batch_ref ?? ready.line?.transaction_id}
              </span>
            </span>
            <button type="button" className="btn-secondary" onClick={clearQuery}>
              <X size={14} aria-hidden="true" /> Xóa lọc
            </button>
            {listState.kind === 'ready' && technicalDetails(listState.correlationId)}
          </div>
        )}
      </SectionCard>

      {listState.kind === 'loading' && (
        <LoadingPanel label="Đang tải các khoản phân bổ và số dư…" />
      )}
      {listState.kind === 'forbidden' && (
        <div role="alert" data-testid="state-forbidden">
          <EmptyState
            icon={Lock}
            title="Bạn chưa có quyền xem phân bổ"
            description="Liên hệ người quản lý cửa hàng để được cấp quyền đối soát."
            action={<div className="flex flex-wrap justify-center gap-2">{recoveryLinks}</div>}
          >
            {technicalDetails(listState.correlationId)}
          </EmptyState>
        </div>
      )}
      {listState.kind === 'capability-off' && (
        <div>
          <CapabilityOffPanel capability={listState.capability} links={FORBIDDEN_LINKS} />
          {technicalDetails(listState.correlationId)}
        </div>
      )}
      {listState.kind === 'error' && (
        <div role="alert" data-testid="state-error">
          <EmptyState
            icon={AlertTriangle}
            title="Chưa tải được các khoản phân bổ"
            description={listState.message}
            action={
              <button
                type="button"
                className="btn-secondary"
                onClick={() => {
                  if (lastSelectorRef.current) void runListQuery(lastSelectorRef.current);
                }}
              >
                Thử lại
              </button>
            }
          >
            {technicalDetails(listState.correlationId)}
          </EmptyState>
        </div>
      )}

      {ready && (
        <AllocationResults
          list={ready}
          reversingId={reversingId}
          toggleReversal={(id) => {
            setReversingId(reversingId === id ? null : id);
            setRevError(null);
            setRevNote('');
          }}
          onAllocate={() => {
            setAllocAmountVnd('');
            setAllocFormError(null);
            setInvalidField(null);
            setAllocLineId(ready.line?.bank_line_id ?? '');
            setAllocAccountId(ready.batch?.carrier_account_id ?? '');
            setAllocBatchRef(ready.batch?.batch_ref ?? '');
            fieldRefs[ready.line ? 'alloc-account-id' : 'alloc-line-id'].current?.focus();
          }}
          reversalForm={(id) => (
            <form
              onSubmit={(event) => void handleReverseSubmit(event, id)}
              className="grid gap-3"
              noValidate
            >
              <div className="grid gap-3 md:grid-cols-2">
                <div>
                  <label htmlFor="reversal-reason" className="block text-sm font-medium">
                    Lý do hoàn tác
                  </label>
                  <select
                    id="reversal-reason"
                    value={revReasonCode}
                    onChange={(event) =>
                      setRevReasonCode(
                        event.target.value as BankAllocationReversalInput['reason_code']
                      )
                    }
                    className="modern-input mt-1 w-full rounded-md px-3 py-2 text-sm"
                  >
                    {Object.entries(REASONS).map(([value, label]) => (
                      <option key={value} value={value}>
                        {label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="reversal-note" className="block text-sm font-medium">
                    Ghi chú hoàn tác (bắt buộc)
                  </label>
                  <input
                    id="reversal-note"
                    value={revNote}
                    required
                    aria-invalid={revError ? true : undefined}
                    aria-describedby={revError ? 'reversal-error' : undefined}
                    onChange={(event) => {
                      setRevNote(event.target.value);
                      setRevError(null);
                    }}
                    className="modern-input mt-1 w-full rounded-md px-3 py-2 text-sm"
                  />
                </div>
              </div>
              {revError && (
                <p role="alert" id="reversal-error" className="text-sm text-(--status-risk-text)">
                  {revError}
                </p>
              )}
              <button
                type="submit"
                disabled={busyAction}
                className="btn-secondary justify-self-start"
              >
                <Undo2 size={16} aria-hidden="true" /> Xác nhận hoàn tác
              </button>
            </form>
          )}
        />
      )}
    </div>
  );
}

export function BankAllocationsPanel() {
  return (
    <SessionScreen
      title="Phân bổ sao kê ngân hàng"
      headerIcon={Wallet}
      discloseReference
      intro="Phân bổ tiền ngân hàng đã nhận cho các đợt đối soát của hãng vận chuyển."
    >
      {(token, onSessionInvalid) => (
        <BankAllocationsContent token={token} onSessionInvalid={onSessionInvalid} />
      )}
    </SessionScreen>
  );
}
