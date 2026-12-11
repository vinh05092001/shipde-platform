'use client';

import { PermissionGate } from '@/components/shell/PermissionGate';
import { SessionScreen } from '@/features/cod-ledger/SessionScreen';
import { QuoteComparisonPanel } from '@/features/quote-comparison/QuoteComparisonPanel';

export default function QuoteComparisonPage() {
  return (
    <PermissionGate
      title="So sánh vận chuyển"
      permission="shipment:quote_carrier"
      message="Bạn không có quyền tra cứu giá cước. Liên hệ chủ shop để được cấp quyền."
    >
      <SessionScreen title="So sánh vận chuyển">
        {(token, onSessionInvalid) => (
          <QuoteComparisonPanel key={token} token={token} onSessionInvalid={onSessionInvalid} />
        )}
      </SessionScreen>
    </PermissionGate>
  );
}
