'use client';

import React, { useContext } from 'react';
import { ShellGrantsKnown, ShellPermissions } from '@/components/shell/AppShell';
import { CalendarRange } from 'lucide-react';
import { SignInPanel } from '@/components/notifications/StatePanels';
import { PageHeader } from '@/components/ui/PageHeader';
import { useAuth } from '@/context/AuthContext';
import { SettlementPeriodsScreen } from '@/features/settlement-periods/SettlementPeriodsScreen';

/** FEAT-BAT-03 Slice B (D13): close a settlement period, or reopen it with a reason. */
export default function SettlementPeriodsPage() {
  const { token, isHydrating, logout } = useAuth();
  const grants = useContext(ShellPermissions);
  const known = useContext(ShellGrantsKnown);
  const canOpen = known && (grants?.includes('reconciliation:run_review_audit') ?? false);
  if (isHydrating) return null;
  return (
    <main className="console-page console-stack">
      <PageHeader
        title="Đóng và mở lại kỳ đối soát"
        icon={CalendarRange}
        description="Đóng kỳ khi đã đối soát xong để phạm vi không đổi nữa. Người duyệt tài chính mở lại kỳ kèm lý do khi có dữ liệu hãng muộn hoặc điều chỉnh ngân hàng."
      />
      {token ? (
        <SettlementPeriodsScreen key={token} token={token} onSession={logout} canOpen={canOpen} />
      ) : (
        <SignInPanel />
      )}
    </main>
  );
}
