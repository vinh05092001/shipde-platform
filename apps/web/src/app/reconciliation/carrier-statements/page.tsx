'use client';

import React from 'react';
import { FileSpreadsheet } from 'lucide-react';
import Link from 'next/link';
import { EmptyState } from '@/components/ui/EmptyState';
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
      title="Bảng kê hãng vận chuyển"
      headerIcon={FileSpreadsheet}
      description="Nhập bảng kê, kiểm tra số tiền theo lô và xem lại các bản đã nhập."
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
  return token ? (
    <>
      <CarrierStatementCard key={token} token={token} onSignIn={logout} />
      <StatementHistory key={`history-${token}`} token={token} onSignIn={logout} />
    </>
  ) : (
    <EmptyState
      kind="forbidden"
      testId="state-unauthenticated"
      title="Bạn cần đăng nhập lại"
      description="Đăng nhập để nhập bảng kê và xem lịch sử của cửa hàng."
      action={
        <Link href="/" className="btn-secondary">
          Đăng nhập
        </Link>
      }
    />
  );
}
