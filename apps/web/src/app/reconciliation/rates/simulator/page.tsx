'use client';

import React, { useCallback, useState } from 'react';
import { RatesTabs } from '@/components/rates/RatesTabs';
import { CorrelationId, SignInPanel } from '@/components/notifications/StatePanels';
import { useAuth } from '@/context/AuthContext';
import { RateSimulatorTab } from '@/features/rate-simulation/RateSimulatorTab';

export default function RateSimulatorPage() {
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
        <h1 className="text-2xl font-bold">Mô phỏng cước</h1>
        <p className="mt-1 text-sm text-(--text-secondary)">
          Tính thử cước của một kiện hàng trên một phiên bản biểu giá và xem từng bước: cân nặng quy
          đổi, làm tròn, khung giá, bước vượt khung, VAT và tổng. Cùng phiên bản và cùng ví dụ luôn
          cho cùng kết quả.
        </p>
      </header>
      <RatesTabs current="simulator" />
      {token ? (
        <RateSimulatorTab key={token} token={token} onSessionInvalid={onSessionInvalid} />
      ) : (
        <div className="space-y-2" data-testid="signed-out">
          <SignInPanel />
          <CorrelationId value={sessionCorrelation} />
        </div>
      )}
    </main>
  );
}
