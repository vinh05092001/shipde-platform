'use client';

import React from 'react';
import { SignInPanel } from '@/components/notifications/StatePanels';
import { PermissionGate } from '@/components/shell/PermissionGate';
import { useAuth } from '@/context/AuthContext';
import { CarrierStatementCard } from '@/features/carrier-statements/CarrierStatementCard';
import { StatementHistory } from '@/features/carrier-statements/StatementHistory';

/**
 * SCR-IMPORT-01 Data sources: carrier statement card (FEAT-IMP-04 Slice B1, D29) and history (Slice B2, D34).
 * Upload, promotion and history reads need reconciliation:import_settlement_bank (IMPORT_PERMISSION);
 * other roles get the denied state instead of a form the API would refuse.
 */
export default function CarrierStatementsPage() {
  return (
    <PermissionGate
      title="Nguồn dữ liệu: bảng kê hãng"
      permission="reconciliation:import_settlement_bank"
      message="Bạn không có quyền nhập bảng kê hãng. Liên hệ chủ shop để được cấp quyền."
    >
      <CarrierStatementsScreen />
    </PermissionGate>
  );
}

function CarrierStatementsScreen() {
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
