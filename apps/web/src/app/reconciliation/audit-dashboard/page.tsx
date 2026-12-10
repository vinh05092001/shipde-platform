'use client';

import React from 'react';
import { ClipboardCheck } from 'lucide-react';
import { AuditSummary } from '@/features/audit-dashboard/AuditSummary';
import { SessionScreen } from '@/features/cod-ledger/SessionScreen';

export default function AuditDashboardPage() {
  return (
    <SessionScreen
      title="Kiểm tra đối soát"
      headerIcon={ClipboardCheck}
      discloseReference
      intro="Theo dõi chất lượng bảng kê, sai lệch vận chuyển và các khoản cần đối soát trong phạm vi của bạn."
    >
      {(token, onSessionInvalid) => (
        <AuditSummary key={token} token={token} onSessionInvalid={onSessionInvalid} />
      )}
    </SessionScreen>
  );
}
