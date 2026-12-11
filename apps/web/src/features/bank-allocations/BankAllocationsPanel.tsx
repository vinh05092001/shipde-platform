'use client';

import { useCallback, useRef, useState, type FormEvent } from 'react';
import { ArrowRightLeft, Check, Wallet } from 'lucide-react';
import { SectionCard } from '@/components/ui/SectionCard';
import { isUuid } from '@/features/cod-ledger/cod-ledger-api';
import { type SessionInvalid, SessionScreen } from '@/features/cod-ledger/SessionScreen';
import { AllocationResults } from './AllocationResults';
import { AllocationLookup } from './AllocationLookup';
import { AllocationFeedback, AllocationQueryState } from './AllocationFeedback';
import { AllocationReversalForm } from './AllocationReversalForm';
import { BankLinePicker, type LineSelection } from './BankLinePicker';
import { BatchPicker, type BatchSelection } from './BatchPicker';
import { INPUT, ReadState } from './AllocationPickerField';
import { BATCH_REF_RE, buildBankAllocationInput } from './bank-allocations-api';
import { defaultAllocationAmount, readSelectedBatch, usePickerRead } from './picker-data';
import { useAllocationActions } from './useAllocationActions';
import { useAllocationQuery } from './useAllocationQuery';

const NO_LINE = { id: '' };
const NO_BATCH = { account: '', ref: '' };

function BankAllocationsContent({
  token,
  onSessionInvalid,
}: {
  token: string;
  onSessionInvalid: SessionInvalid;
}) {
  const [line, setLine] = useState<LineSelection>(NO_LINE);
  const [batch, setBatch] = useState<BatchSelection>(NO_BATCH);
  const [amountDraft, setAmountDraft] = useState<string | null>(null);
  const [formError, setFormError] = useState<{ id: string; text: string } | null>(null);
  const [reversingId, setReversingId] = useState<string | null>(null);
  const lineRef = useRef<HTMLSelectElement>(null);
  const accountRef = useRef<HTMLInputElement | HTMLSelectElement | null>(null);
  const batchRef = useRef<HTMLSelectElement>(null);
  const amountRef = useRef<HTMLInputElement>(null);
  const context = { token, onSessionInvalid };
  const query = useAllocationQuery(token, onSessionInvalid);
  const actions = useAllocationActions(token, onSessionInvalid, query.refresh);
  const busy = actions.busyAction;
  const ready = query.state.kind === 'ready' ? query.state.list : null;
  const canReadBalance =
    line.remaining !== undefined && isUuid(batch.account) && BATCH_REF_RE.test(batch.ref);
  const loadBalance = useCallback(
    (signal: AbortSignal) => readSelectedBatch(batch.account, batch.ref, signal),
    [batch.account, batch.ref]
  );
  const balance = usePickerRead(
    context,
    canReadBalance ? JSON.stringify([batch.account, batch.ref, actions.revision]) : null,
    loadBalance
  );
  const batchRemaining = balance.answer && 'value' in balance.answer ? balance.answer.value : null;
  const amount = amountDraft ?? defaultAllocationAmount(line.remaining ?? null, batchRemaining);

  function chooseLine(next: LineSelection) {
    setLine(next);
    const exact = next.choice?.exact;
    if (exact) setBatch({ ...exact, exact: true });
    else if (batch.exact) setBatch(NO_BATCH);
    setAmountDraft(null);
    setFormError(null);
  }
  function chooseBatch(next: BatchSelection) {
    setBatch(next);
    setAmountDraft(null);
    setFormError(null);
  }

  function allocate(event: FormEvent) {
    event.preventDefault();
    const built = buildBankAllocationInput({
      bankLineId: line.id,
      carrierAccountId: batch.account,
      batchRef: batch.ref,
      amountVnd: amount,
    });
    if ('error' in built) {
      const [id, control, message] = !isUuid(line.id)
        ? (['alloc-line-id', lineRef, 'Hãy chọn giao dịch nhận tiền.'] as const)
        : !isUuid(batch.account)
          ? (['alloc-account-id', accountRef, 'Hãy chọn tài khoản hãng vận chuyển.'] as const)
          : !BATCH_REF_RE.test(batch.ref)
            ? (['alloc-batch-ref', batchRef, 'Hãy chọn đợt đối soát.'] as const)
            : (['alloc-amount-vnd', amountRef, built.error] as const);
      setFormError({ id, text: message });
      control.current?.focus();
      return;
    }
    setFormError(null);
    void actions.allocate(built.input, () => {
      setLine(NO_LINE);
      setBatch(NO_BATCH);
      setAmountDraft(null);
    });
  }

  const allocationErrorId = 'bank-alloc-form-error';

  return (
    <div className="grid min-w-0 gap-4">
      <SectionCard
        title="Lập phân bổ"
        icon={ArrowRightLeft}
        description="Một giao dịch có thể trả cho nhiều đợt, và một đợt có thể nhận tiền từ nhiều giao dịch."
      >
        <form onSubmit={allocate} className="grid gap-4" noValidate>
          <div className="grid gap-4 md:grid-cols-2">
            <fieldset className="grid min-w-0 content-start gap-3">
              <legend className="mb-3 text-sm font-semibold">Giao dịch ngân hàng</legend>
              <BankLinePicker
                id="alloc-line-id"
                context={context}
                creation
                value={line}
                onChange={chooseLine}
                controlRef={lineRef}
                revision={actions.revision}
                disabled={busy}
                invalid={formError?.id === 'alloc-line-id'}
                describedBy={formError?.id === 'alloc-line-id' ? allocationErrorId : undefined}
              />
              <div>
                <label htmlFor="alloc-amount-vnd" className="block text-sm font-medium">
                  Số tiền phân bổ (đồng)
                </label>
                <input
                  id="alloc-amount-vnd"
                  ref={amountRef}
                  className={INPUT}
                  value={amount}
                  inputMode="numeric"
                  disabled={busy}
                  aria-invalid={formError?.id === 'alloc-amount-vnd' || undefined}
                  aria-describedby={
                    formError?.id === 'alloc-amount-vnd' ? allocationErrorId : undefined
                  }
                  onChange={(e) => {
                    setAmountDraft(e.target.value);
                    setFormError(null);
                  }}
                />
              </div>
              <ReadState state={balance} enabled={canReadBalance} disabled={busy} />
            </fieldset>
            <fieldset className="grid min-w-0 content-start gap-3">
              <legend className="mb-3 text-sm font-semibold">Đợt nhận phân bổ</legend>
              <BatchPicker
                context={context}
                value={batch}
                onChange={chooseBatch}
                prefix="alloc"
                disabled={busy}
                invalid={formError?.id}
                describedBy={allocationErrorId}
                accountRef={accountRef}
                batchRef={batchRef}
              />
            </fieldset>
          </div>
          {formError && (
            <p id={allocationErrorId} role="alert" className="text-sm text-(--status-risk-text)">
              {formError.text}
            </p>
          )}
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-(--border-card) pt-3">
            <p role="note" className="text-sm text-(--text-secondary)">
              Số tiền phân bổ phải nằm trong số dư của cả giao dịch và đợt đối soát.
            </p>
            <button type="submit" className="btn-primary" disabled={busy}>
              <Check size={16} aria-hidden="true" /> Xác nhận phân bổ
            </button>
          </div>
        </form>
      </SectionCard>
      <AllocationFeedback feedback={actions.feedback} />
      <AllocationLookup
        context={context}
        query={query}
        revision={actions.revision}
        onQueryChange={() => setReversingId(null)}
      />
      <AllocationQueryState listState={query.state} retry={query.refresh} />
      {ready && (
        <AllocationResults
          list={ready}
          reversingId={reversingId}
          toggleReversal={(id) => {
            setReversingId(reversingId === id ? null : id);
            actions.setRevError(null);
          }}
          onAllocate={() => {
            chooseLine(
              ready.line
                ? {
                    id: ready.line.bank_line_id,
                    reference: ready.line.transaction_id,
                    remaining: ready.line.remaining_vnd,
                  }
                : NO_LINE
            );
            chooseBatch(
              ready.batch
                ? { account: ready.batch.carrier_account_id, ref: ready.batch.batch_ref }
                : NO_BATCH
            );
            (ready.line ? accountRef : lineRef).current?.focus();
          }}
          reversalForm={(id) => (
            <AllocationReversalForm
              key={id}
              busyAction={busy}
              revError={actions.revError}
              onEdit={() => actions.setRevError(null)}
              onReverse={(reason, note) =>
                void actions.reverse(id, reason, note, () => setReversingId(null))
              }
            />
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
        <BankAllocationsContent key={token} token={token} onSessionInvalid={onSessionInvalid} />
      )}
    </SessionScreen>
  );
}
