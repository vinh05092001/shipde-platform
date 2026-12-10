'use client';

import { FileWarning } from 'lucide-react';
import React, { useCallback, useEffect, useState } from 'react';
import { CorrelationId, SignInPanel } from '@/components/notifications/StatePanels';
import { PageHeader } from '@/components/ui/PageHeader';
import { useAuth } from '@/context/AuthContext';
import { ClaimAttachmentsPanel } from '../claim-evidence/ClaimAttachmentsPanel';
import { ClaimEvidencePanel } from '../claim-evidence/ClaimEvidencePanel';
import { ClaimTrackingPanel } from '../claim-tracking/ClaimTrackingPanel';
import { ClaimSubmitPanel } from './ClaimSubmitPanel';
import {
  discardOtherSessionCode,
  handOffSessionCode,
  peekSessionCode,
  takeSessionCode,
} from './session-handoff';

/** Sign-in with the ended session's 401 lookup code, taken once across AppShell's remount (D12). */
export function SignedOutClaim({ claimId }: { claimId: string }) {
  // Peek during render (StrictMode may repeat it); take the code once mounted.
  const [correlationId] = useState(() => peekSessionCode(claimId));
  useEffect(() => {
    takeSessionCode(claimId);
  }, [claimId]);
  return (
    <div className="space-y-2" data-testid="signed-out">
      <SignInPanel />
      <CorrelationId disclosure value={correlationId} />
    </div>
  );
}

/**
 * SCR-CASE-01 for one claim (FEAT-CLM-03 Slice B, D9): the submission section, the evidence
 * section (FEAT-CLM-02 Slice B, D11) and the carrier tracking section (FEAT-CLM-04 Slice B1, D14).
 * The deadline waits for its read API.
 */
export function ClaimCaseScreen({ claimId }: { claimId: string }) {
  const { token, isHydrating, logout } = useAuth();
  useEffect(() => {
    if (token) discardOtherSessionCode(token);
  }, [token]);
  // Logout makes AppShell remount this whole screen, so the 401 lookup code crosses in the
  // session handoff (module memory) rather than in this component's state (D12).
  const onSessionInvalid = useCallback(
    (correlationId: string) => {
      if (token) handOffSessionCode(claimId, token, correlationId);
      logout();
    },
    [claimId, token, logout]
  );
  // Sections whose read answered 403; when all three did, the submit action is hidden too.
  const [forbidden, setForbidden] = useState<Record<string, boolean>>({});
  const reportEvidence = useCallback(
    (no: boolean) => setForbidden((f) => ({ ...f, evidence: no })),
    []
  );
  const reportFiles = useCallback((no: boolean) => setForbidden((f) => ({ ...f, files: no })), []);
  const reportTracking = useCallback(
    (no: boolean) => setForbidden((f) => ({ ...f, tracking: no })),
    []
  );
  const allForbidden = Boolean(forbidden.evidence && forbidden.files && forbidden.tracking);
  if (isHydrating) return null;
  return (
    <main className="console-page console-stack">
      <PageHeader
        title="Khiếu nại"
        description="Kiểm tra bằng chứng, ghi nhận lần gửi và theo dõi phản hồi của hãng vận chuyển."
        icon={FileWarning}
      />
      {token ? (
        <>
          {!allForbidden && (
            <ClaimSubmitPanel
              key={`${token}:${claimId}`}
              token={token}
              claimId={claimId}
              onSessionInvalid={onSessionInvalid}
            />
          )}
          <ClaimEvidencePanel
            key={`evidence:${token}:${claimId}`}
            token={token}
            claimId={claimId}
            onSessionInvalid={onSessionInvalid}
            onForbidden={reportEvidence}
          />
          <ClaimAttachmentsPanel
            key={`files:${token}:${claimId}`}
            token={token}
            claimId={claimId}
            onSessionInvalid={onSessionInvalid}
            onForbidden={reportFiles}
          />
          <ClaimTrackingPanel
            key={`tracking:${token}:${claimId}`}
            token={token}
            claimId={claimId}
            onSessionInvalid={onSessionInvalid}
            onForbidden={reportTracking}
          />
        </>
      ) : (
        <SignedOutClaim claimId={claimId} />
      )}
    </main>
  );
}
