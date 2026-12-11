'use client';

import { useRef, useState, type FormEvent } from 'react';
import { FileSearch, Search, X } from 'lucide-react';
import { CorrelationId } from '@/components/notifications/StatePanels';
import { SectionCard } from '@/components/ui/SectionCard';
import { isUuid } from '@/features/cod-ledger/cod-ledger-api';
import { BankLinePicker, type LineSelection } from './BankLinePicker';
import { BatchPicker, type BatchSelection } from './BatchPicker';
import { ChoiceField } from './AllocationPickerField';
import { BATCH_REF_RE } from './bank-allocations-api';
import { businessLabel, type PickerContext } from './picker-data';
import type { useAllocationQuery } from './useAllocationQuery';

const NO_LINE = { id: '' };
const NO_BATCH = { account: '', ref: '' };

export function AllocationLookup({
  context,
  query,
  revision,
  onQueryChange,
}: {
  context: PickerContext;
  query: ReturnType<typeof useAllocationQuery>;
  revision: number;
  onQueryChange: () => void;
}) {
  const [mode, setMode] = useState<'line' | 'batch'>('line');
  const [lookupLine, setLookupLine] = useState<LineSelection>(NO_LINE);
  const [lookupBatch, setLookupBatch] = useState<BatchSelection>(NO_BATCH);
  const [lookupError, setLookupError] = useState<{ id: string; text: string } | null>(null);
  const lookupLineRef = useRef<HTMLSelectElement>(null);
  const lookupAccountRef = useRef<HTMLInputElement | HTMLSelectElement | null>(null);
  const lookupBatchRef = useRef<HTMLSelectElement>(null);
  const ready = query.state.kind === 'ready' ? query.state.list : null;
  function lookup(event: FormEvent) {
    event.preventDefault();
    if (mode === 'line' && !isUuid(lookupLine.id)) {
      setLookupError({ id: 'query-line-id', text: 'Hãy chọn giao dịch cần xem.' });
      lookupLineRef.current?.focus();
      return;
    }
    if (mode === 'batch' && (!isUuid(lookupBatch.account) || !BATCH_REF_RE.test(lookupBatch.ref))) {
      const needsAccount = !isUuid(lookupBatch.account);
      setLookupError({
        id: needsAccount ? 'query-account-id' : 'query-batch-ref',
        text: needsAccount
          ? 'Hãy chọn tài khoản hãng vận chuyển.'
          : 'Hãy chọn đợt đối soát cần xem.',
      });
      (needsAccount ? lookupAccountRef : lookupBatchRef).current?.focus();
      return;
    }
    setLookupError(null);
    onQueryChange();
    void query.run(
      mode === 'line'
        ? { mode: 'line', bankLineId: lookupLine.id }
        : { mode: 'batch', carrierAccountId: lookupBatch.account, batchRef: lookupBatch.ref }
    );
  }
  const queryErrorId = 'bank-alloc-query-error';
  return (
    <SectionCard
      title="Tra cứu phân bổ"
      icon={FileSearch}
      description="Xem các khoản đã xác nhận và số dư của một dòng sao kê hoặc một đợt đối soát."
    >
      <form onSubmit={lookup} className="grid gap-3" noValidate>
        <ChoiceField
          id="allocation-selector"
          label="Tra cứu theo"
          value={mode}
          choices={[
            { id: 'line', label: 'Dòng sao kê' },
            { id: 'batch', label: 'Đợt đối soát' },
          ]}
          placeholder="Chọn cách tra cứu"
          onChange={(v) => {
            setMode(v === 'batch' ? 'batch' : 'line');
            setLookupError(null);
          }}
        />
        {mode === 'line' ? (
          <BankLinePicker
            id="query-line-id"
            context={context}
            creation={false}
            value={lookupLine}
            onChange={(v) => {
              setLookupLine(v);
              setLookupError(null);
            }}
            controlRef={lookupLineRef}
            revision={revision}
            invalid={lookupError?.id === 'query-line-id'}
            describedBy={lookupError ? queryErrorId : undefined}
          />
        ) : (
          <BatchPicker
            context={context}
            value={lookupBatch}
            prefix="query"
            onChange={(v) => {
              setLookupBatch(v);
              setLookupError(null);
            }}
            invalid={lookupError?.id}
            describedBy={queryErrorId}
            accountRef={lookupAccountRef}
            batchRef={lookupBatchRef}
          />
        )}
        <button
          type="submit"
          className="btn-secondary justify-self-start"
          disabled={query.state.kind === 'loading'}
        >
          <Search size={16} aria-hidden="true" /> Xem phân bổ
        </button>
        {lookupError && (
          <p id={queryErrorId} role="alert" className="text-sm text-(--status-risk-text)">
            {lookupError.text}
          </p>
        )}
      </form>
      {ready && (
        <div className="mt-3 flex flex-wrap items-center gap-3 border-t border-(--border-card) pt-3">
          <span className="filter-chip max-w-full">
            {ready.line ? 'Dòng sao kê' : 'Đợt đối soát'}
            <span className="truncate">
              {businessLabel(
                ready.batch?.batch_ref ??
                  ready.line?.transaction_id ??
                  (ready.pending_statement_import_id ? 'Chờ điều chỉnh' : '')
              )}
            </span>
          </span>
          <button
            type="button"
            className="btn-secondary"
            onClick={() => {
              query.clear();
              setLookupError(null);
              setLookupLine(NO_LINE);
              setLookupBatch(NO_BATCH);
              onQueryChange();
            }}
          >
            <X size={14} aria-hidden="true" /> Xóa lọc
          </button>
          {query.state.kind === 'ready' && (
            <CorrelationId disclosure value={query.state.correlationId} />
          )}
        </div>
      )}
    </SectionCard>
  );
}
