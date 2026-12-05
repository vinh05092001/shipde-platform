'use client';

import { UsageStatementPanel } from '@/features/billing-usage/UsageStatementPanel';
import { SessionScreen } from '@/features/cod-ledger/SessionScreen';

export default function BillingUsagePage() {
  return (
    <SessionScreen
      title="Bảng kê sử dụng & phí đối soát"
      intro="Theo dõi từng vận đơn đã tính phí, bảng giá áp dụng và thực hiện điều chỉnh có kiểm toán theo kỳ tháng."
    >
      {(token, onSessionInvalid) => (
        <UsageStatementPanel token={token} onSessionInvalid={onSessionInvalid} />
      )}
    </SessionScreen>
  );
}
