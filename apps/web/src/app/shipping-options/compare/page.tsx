'use client';

import { SessionScreen } from '@/features/cod-ledger/SessionScreen';
import { QuoteComparisonPanel } from '@/features/quote-comparison/QuoteComparisonPanel';

export default function QuoteComparisonPage() {
  return (
    <SessionScreen
      title="So sánh báo giá vận chuyển trực tiếp"
      intro="So sánh đồng thời các phương án còn hiệu lực theo tiêu chí Rẻ nhất, Nhanh nhất và Cân bằng, tách biệt rõ hãng lỗi hoặc quá thời gian chờ."
    >
      {(token, onSessionInvalid) => (
        <QuoteComparisonPanel token={token} onSessionInvalid={onSessionInvalid} />
      )}
    </SessionScreen>
  );
}
