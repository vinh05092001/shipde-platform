'use client';

import React from 'react';
import { SignInPanel } from '@/components/notifications/StatePanels';
import { useAuth } from '@/context/AuthContext';
import { CarrierStatementCard } from '@/features/carrier-statements/CarrierStatementCard';
import { StatementHistory } from '@/features/carrier-statements/StatementHistory';

/** SCR-IMPORT-01 Data sources: carrier statement card (FEAT-IMP-04 Slice B1, D29) and history (Slice B2, D34). */
export default function CarrierStatementsPage() {
  const { token, isHydrating, logout } = useAuth();
  if (isHydrating) return null;
  return (
    <main className="mx-auto max-w-6xl space-y-6 px-4 py-8 sm:px-6">
      <div>
        <h1 className="text-2xl font-bold">Nguồn dữ liệu: bảng kê hãng</h1>
        <p className="mt-1 text-sm text-(--text-secondary)">
          Nhập bảng kê đối soát của một tài khoản hãng và xem ngay từng lô có khớp tổng hãng khai
          hay không, cùng mọi vấn đề theo dòng.
        </p>
      </div>
      {token ? (
        <>
          <CarrierStatementCard key={token} token={token} onSignIn={logout} />
          <StatementHistory key={`history-${token}`} token={token} onSignIn={logout} />
        </>
      ) : (
        <SignInPanel />
      )}
    </main>
  );
}
