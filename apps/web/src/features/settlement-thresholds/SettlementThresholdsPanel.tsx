'use client';

import { Banknote, Info } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { CorrelationId } from '@/components/notifications/StatePanels';
import { EmptyState } from '@/components/ui/EmptyState';
import { SectionCard } from '@/components/ui/SectionCard';
import { useCarrierAccountLabels } from '@/features/carriers/accounts/useCarrierAccountLabels';
import { type SessionInvalid, SessionScreen } from '@/features/cod-ledger/SessionScreen';
import { urlState } from './threshold-url';
import { ThresholdForms } from './ThresholdForms';
import { ThresholdVersionsSection } from './ThresholdVersionsSection';
import { useThresholdActions } from './useThresholdActions';
import { useThresholdList } from './useThresholdList';
import { useThresholdLookup } from './useThresholdLookup';

function SettlementThresholdsContent({
  token,
  onSessionInvalid,
}: {
  token: string;
  onSessionInvalid: SessionInvalid;
}) {
  const searchParams = useSearchParams();
  const accounts = useCarrierAccountLabels(token);
  const [initial] = useState(() => urlState(searchParams?.toString() ?? ''));
  const list = useThresholdList(token, onSessionInvalid, initial.account);
  const lookup = useThresholdLookup(token, onSessionInvalid, initial);
  const actions = useThresholdActions(token, onSessionInvalid, list.triggerReload);
  const { restoreList } = list;
  const { restoreLookup } = lookup;
  const { feedback } = actions;
  useEffect(() => {
    const restore = () => {
      const state = urlState(window.location.search);
      restoreList(state.account);
      restoreLookup(state);
    };
    window.addEventListener('popstate', restore);
    return () => window.removeEventListener('popstate', restore);
  }, [restoreList, restoreLookup]);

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

      <ThresholdForms accounts={accounts} actions={actions} lookup={lookup} />
      <ThresholdVersionsSection
        accounts={accounts}
        list={list}
        busyAction={actions.busyAction}
        handleApprove={actions.handleApprove}
      />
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
