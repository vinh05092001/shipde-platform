'use client';

import { useCallback, useState } from 'react';
import type { SessionInvalid } from '@/features/cod-ledger/SessionScreen';
import { beginLedgerSession, isCurrentSession } from '@/features/cod-ledger/session-end';
import { formatVnd } from '@/features/finding-cases/case-labels';
import {
  approveSettlementThreshold,
  buildSettlementThresholdInput,
  createSettlementThreshold,
  SettlementThresholdError,
} from './settlement-thresholds-api';

type ActionFeedback =
  | { kind: 'none' }
  | { kind: 'success'; message: string; correlationId: string }
  | { kind: 'error'; message: string; correlationId: string | null };

export function useThresholdActions(
  token: string,
  onSessionInvalid: SessionInvalid,
  triggerReload: () => void
) {
  const [carrierAccountId, setCarrierAccountId] = useState('');
  const [minimumRemittanceVnd, setMinimumRemittanceVnd] = useState('500000');
  const [sourceReference, setSourceReference] = useState('');
  const [effectiveFrom, setEffectiveFrom] = useState('2026-12-06');
  const [createError, setCreateError] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState(false);
  const [feedback, setFeedback] = useState<ActionFeedback>({ kind: 'none' });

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

  return {
    carrierAccountId,
    setCarrierAccountId,
    minimumRemittanceVnd,
    setMinimumRemittanceVnd,
    sourceReference,
    setSourceReference,
    effectiveFrom,
    setEffectiveFrom,
    createError,
    busyAction,
    feedback,
    handleCreateSubmit,
    handleApprove,
  };
}
