'use client';

import React, { useCallback } from 'react';
import { NotFoundPanel, RecordGate, SignInPanel } from '@/components/notifications/StatePanels';
import { useAuth } from '@/context/AuthContext';
import { storedSessionToken } from '@/features/branch-activity/api';
import { checkStatementImport } from '@/features/carrier-statements/statement-reads-api';
import { WeightFindingsPanel } from './WeightFindingsPanel';

/** `/reconciliation/imports/{id}/weight-findings` (SCR-AUD-01, FEAT-AUD-04 Slice B, D10). */
export function WeightFindingsPage({ importId }: { importId: string }) {
  const { token, isHydrating, logout } = useAuth();
  // D12: a 401 signs out only if it answered the session still stored; a stale tab's 401 must
  // not end a newer sign-in.
  const onExpired = useCallback(() => {
    if (token && storedSessionToken() === token) logout();
  }, [token, logout]);
  if (isHydrating) return null;
  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <header>
        <h1 className="text-2xl font-bold">Nghi vấn cân nặng của bảng kê hãng</h1>
        <p className="mt-1 text-sm text-[var(--text-secondary)]">
          Bảng kê: <span className="font-mono break-all">{importId}</span>
        </p>
      </header>
      {token ? (
        // Remounted per session, so no result of one session is shown in another.
        <RecordGate
          checkKey={`${token}:${importId}`}
          check={() => checkStatementImport(token, importId)}
          notFound={
            <NotFoundPanel
              message="Không tìm thấy bảng kê này trong cửa hàng của bạn."
              back={{ href: '/reconciliation/carrier-statements', label: 'Về bảng kê hãng' }}
            />
          }
        >
          <WeightFindingsPanel
            key={token}
            importId={importId}
            token={token}
            onExpired={onExpired}
          />
        </RecordGate>
      ) : (
        <SignInPanel />
      )}
    </div>
  );
}
