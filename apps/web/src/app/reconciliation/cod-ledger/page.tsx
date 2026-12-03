'use client';

import React, { useCallback, useRef, useState } from 'react';
import { CorrelationId, SignInPanel } from '@/components/notifications/StatePanels';
import { useAuth } from '@/context/AuthContext';
import { CodLedgerList } from '@/features/cod-ledger/CodLedgerList';

export default function CodLedgerPage() {
  const { token, isHydrating, logout } = useAuth();
  // The list unmounts once logout drops the token, so the 401 correlation id lives here.
  const [sessionCorrelation, setSessionCorrelation] = useState<string | null>(null);
  const latest = useRef(0);
  const onSessionInvalid = useCallback(
    (correlationId: Promise<string>) => {
      const mine = ++latest.current;
      setSessionCorrelation(null);
      // Drop this session at once; the id arrives with the body (or a fallback) shortly after.
      logout();
      void correlationId.then((id) => {
        if (latest.current === mine) setSessionCorrelation(id);
      });
    },
    [logout]
  );
  if (isHydrating) return null;
  return (
    <main className="mx-auto max-w-7xl space-y-6 px-4 py-8 sm:px-6">
      <header>
        <h1 className="text-2xl font-bold">Sổ COD theo vận đơn</h1>
        <p className="mt-1 text-sm text-(--text-secondary)">
          COD dự kiến của từng vận đơn đã giao so với số hãng báo trên bảng kê đã khớp chính xác.
          Khớp báo cáo hãng chưa có nghĩa là tiền đã về ngân hàng.
        </p>
      </header>
      {token ? (
        <CodLedgerList key={token} token={token} onSessionInvalid={onSessionInvalid} />
      ) : (
        <div className="space-y-2" data-testid="signed-out">
          <SignInPanel />
          <CorrelationId value={sessionCorrelation} />
        </div>
      )}
    </main>
  );
}
