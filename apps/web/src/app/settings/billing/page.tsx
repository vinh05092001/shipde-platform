'use client';

import { PermissionGate } from '@/components/shell/PermissionGate';
import { RenewalPanel } from '@/features/billing-usage/RenewalPanel';
import { UsageStatementPanel } from '@/features/billing-usage/UsageStatementPanel';
import { SessionScreen } from '@/features/cod-ledger/SessionScreen';

export default function BillingUsagePage() {
  return (
    <PermissionGate
      title="Bảng kê sử dụng & phí đối soát"
      permission="reconciliation:run_review_audit"
    >
      <SessionScreen
        title="Bảng kê sử dụng & phí đối soát"
        intro="Theo dõi từng vận đơn đã tính phí, bảng giá áp dụng và thực hiện điều chỉnh có kiểm toán theo kỳ tháng."
      >
        {(token, onSessionInvalid) => (
          <>
            <RenewalPanel key={token} token={token} onSessionInvalid={onSessionInvalid} />
            <UsageStatementPanel token={token} onSessionInvalid={onSessionInvalid} />
          </>
        )}
      </SessionScreen>
    </PermissionGate>
  );
}
