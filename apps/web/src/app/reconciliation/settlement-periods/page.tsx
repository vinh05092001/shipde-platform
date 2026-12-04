'use client';

import React from 'react';
import { SignInPanel } from '@/components/notifications/StatePanels';
import { useAuth } from '@/context/AuthContext';
import { SettlementPeriodsScreen } from '@/features/settlement-periods/SettlementPeriodsScreen';

/** FEAT-BAT-03 Slice B (D13): close a settlement period, or reopen it with a reason. */
export default function SettlementPeriodsPage() {
  const { token, isHydrating, logout } = useAuth();
  if (isHydrating) return null;
  return (
    <main className="mx-auto max-w-5xl space-y-6 px-4 py-8 sm:px-6">
      <div>
        <h1 className="text-2xl font-bold">Đóng và mở lại kỳ đối soát</h1>
        <p className="mt-1 text-sm text-(--text-secondary)">
          Đóng kỳ khi đã đối soát xong để phạm vi không đổi nữa. Người duyệt tài chính mở lại kỳ kèm
          lý do khi có dữ liệu hãng muộn hoặc điều chỉnh ngân hàng.
        </p>
      </div>
      {token ? (
        <SettlementPeriodsScreen key={token} token={token} onSession={logout} />
      ) : (
        <SignInPanel />
      )}
    </main>
  );
}
