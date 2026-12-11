'use client';

import { useState, type FormEvent } from 'react';
import { Undo2 } from 'lucide-react';
import type { BankAllocationReversalInput } from '@shipde/contracts';
import { REASONS } from './allocation-labels';

export function AllocationReversalForm({
  busyAction,
  revError,
  onReverse,
  onEdit,
}: {
  busyAction: boolean;
  onEdit: () => void;
  revError: string | null;
  onReverse: (reason: BankAllocationReversalInput['reason_code'], note: string) => void;
}) {
  const [revReasonCode, setRevReasonCode] =
    useState<BankAllocationReversalInput['reason_code']>('WRONG_AMOUNT');
  const [revNote, setRevNote] = useState('');
  function onSubmit(e: FormEvent) {
    e.preventDefault();
    onReverse(revReasonCode, revNote);
  }
  return (
    <form onSubmit={onSubmit} className="grid gap-3" noValidate>
      <div className="grid gap-3 md:grid-cols-2">
        <div>
          <label htmlFor="reversal-reason" className="block text-sm font-medium">
            Lý do hoàn tác
          </label>
          <select
            id="reversal-reason"
            value={revReasonCode}
            onChange={(event) =>
              setRevReasonCode(event.target.value as BankAllocationReversalInput['reason_code'])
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
              onEdit();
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
      <button type="submit" disabled={busyAction} className="btn-secondary justify-self-start">
        <Undo2 size={16} aria-hidden="true" /> Xác nhận hoàn tác
      </button>
    </form>
  );
}
