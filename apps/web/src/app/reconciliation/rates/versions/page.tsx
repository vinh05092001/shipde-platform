'use client';

import React, { useCallback, useState } from 'react';
import { RatesTabs } from '@/components/rates/RatesTabs';
import { CorrelationId, SignInPanel } from '@/components/notifications/StatePanels';
import { useAuth } from '@/context/AuthContext';
import { RateVersionTab } from '@/features/rate-versions/RateVersionTab';

export default function RateVersionsPage() {
  const { token, isHydrating, logout } = useAuth();
  // The tab unmounts once logout drops the token, so the 401 correlation id lives here.
  const [sessionCorrelation, setSessionCorrelation] = useState<string | null>(null);
  const onSessionInvalid = useCallback(
    (correlationId: string) => {
      setSessionCorrelation(correlationId);
      logout();
    },
    [logout]
  );
  if (isHydrating) return null;
  return (
    <main className="mx-auto max-w-6xl space-y-6 px-4 py-8 sm:px-6">
      <header>
        <h1 className="text-2xl font-bold">Biểu giá</h1>
        <p className="mt-1 text-sm text-(--text-secondary)">
          Phiên bản biểu giá cước theo tài khoản hãng và dịch vụ. Một phiên bản chỉ được duyệt bởi
          người không soạn và không gửi duyệt nó; chỉ phiên bản đã duyệt mới dùng để kết luận cước
          hãng thu sai.
        </p>
      </header>
      <RatesTabs current="versions" />
      {token ? (
        <RateVersionTab key={token} token={token} onSessionInvalid={onSessionInvalid} />
      ) : (
        <div className="space-y-2" data-testid="signed-out">
          <SignInPanel />
          <CorrelationId value={sessionCorrelation} />
        </div>
      )}
    </main>
  );
}
