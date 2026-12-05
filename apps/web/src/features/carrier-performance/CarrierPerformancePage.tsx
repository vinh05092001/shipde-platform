'use client';

import React, { useCallback } from 'react';
import { SignInPanel } from '@/components/notifications/StatePanels';
import { useAuth } from '@/context/AuthContext';
import { storedSessionToken } from '@/features/branch-activity/api';
import { CarrierPerformancePanel } from './CarrierPerformancePanel';
import { answeredStoredSession } from './useCarrierPerformance';

/** SCR-REPORT-01 `/reports` — Carrier performance comparison (FEAT-DASH-02 Slice B). */
export function CarrierPerformancePage() {
  const { token, isHydrating, logout } = useAuth();

  // D15: sign out on 401 only if the rejected request still matches the stored session token;
  // a slow 401 from an older tab must never clear a newer sign-in.
  const onExpired = useCallback(() => {
    if (answeredStoredSession(token, storedSessionToken())) logout();
  }, [token, logout]);

  if (isHydrating) return null;

  return (
    <main className="mx-auto max-w-7xl space-y-6 px-4 py-8 sm:px-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-bold text-(--text-primary)">Hiệu suất hãng vận chuyển</h1>
        <p className="text-sm text-(--text-secondary)">
          So sánh sản lượng, kết quả giao nhận, tỷ lệ thành công, hoàn, ngoại lệ và chênh lệch cước
          báo giá so với thực tính (VND) theo từng hãng.
        </p>
      </header>
      {token ? (
        // Remounted on token change so another session or tenant never inherits prior figures.
        <CarrierPerformancePanel key={token} token={token} onExpired={onExpired} />
      ) : (
        <SignInPanel />
      )}
    </main>
  );
}
