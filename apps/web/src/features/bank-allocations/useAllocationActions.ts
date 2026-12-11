'use client';

import { useRef, useState } from 'react';
import type { BankAllocationReversalInput } from '@shipde/contracts';
import type { SessionInvalid } from '@/features/cod-ledger/SessionScreen';
import { beginLedgerSession, isCurrentSession } from '@/features/cod-ledger/session-end';
import { clientRequestId } from '@/features/cod-ledger/cod-ledger-api';
import { formatVnd } from '@/features/finding-cases/case-labels';
import { REASONS } from './allocation-labels';
import { businessLabel } from './picker-data';
import {
  BankAllocationError,
  buildBankAllocationInput,
  buildReversalInput,
  createBankAllocation,
  reverseBankAllocation,
} from './bank-allocations-api';

export type ActionFeedback =
  | { kind: 'none' }
  | { kind: 'success'; message: string; correlationId: string }
  | { kind: 'error'; message: string; correlationId: string | null };

export function useAllocationActions(
  token: string,
  onSessionInvalid: SessionInvalid,
  refresh: () => void
) {
  const [busyAction, setBusyAction] = useState(false);
  const [feedback, setFeedback] = useState<ActionFeedback>({ kind: 'none' });
  const [revision, bumpRevision] = useState(0);
  const allocationAttempt = useRef<{ input: string; key: string } | null>(null);
  const allocationInFlight = useRef(false);
  const [revError, setRevError] = useState<string | null>(null);

  async function allocate(
    body: Extract<ReturnType<typeof buildBankAllocationInput>, { input: unknown }>['input'],
    onSuccess: () => void
  ) {
    if (allocationInFlight.current) return;
    setFeedback({ kind: 'none' });
    const input = JSON.stringify(body);
    const attempt =
      allocationAttempt.current?.input === input
        ? allocationAttempt.current
        : { input, key: clientRequestId() };
    allocationAttempt.current = attempt;
    allocationInFlight.current = true;
    const session = beginLedgerSession(token);
    setBusyAction(true);
    try {
      const res = await createBankAllocation(body, attempt.key);
      if (!isCurrentSession(session)) return;
      allocationAttempt.current = null;
      setFeedback({
        kind: 'success',
        message: res.replayed
          ? `Đã nhận kết quả phân bổ ${formatVnd(res.allocation.amount_vnd)} đã ghi trước đó. Tra cứu để xem các khoản phân bổ hiện tại.`
          : `Đã xác nhận phân bổ ${formatVnd(res.allocation.amount_vnd)} vào đợt ${businessLabel(res.allocation.batch_ref)}. Còn lại dòng sao kê: ${formatVnd(res.allocation.line_remaining_vnd)}, còn lại đợt: ${formatVnd(res.allocation.batch_remaining_vnd)}.`,
        correlationId: res.correlationId,
      });
      onSuccess();
      bumpRevision((n) => n + 1);
      refresh();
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

  async function reverse(
    allocationId: string,
    reason: BankAllocationReversalInput['reason_code'],
    note: string,
    onSuccess: () => void
  ) {
    if (allocationInFlight.current) return;
    setRevError(null);
    setFeedback({ kind: 'none' });
    const built = buildReversalInput(reason, note);
    if ('error' in built) {
      setRevError(built.error);
      return;
    }
    allocationInFlight.current = true;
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
      onSuccess();
      bumpRevision((n) => n + 1);
      refresh();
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
      allocationInFlight.current = false;
      setBusyAction(false);
    }
  }

  return { busyAction, feedback, revision, revError, setRevError, allocate, reverse };
}
