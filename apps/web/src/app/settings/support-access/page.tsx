'use client';

import { SessionScreen } from '@/features/cod-ledger/SessionScreen';
import { SupportAccessPanel } from '@/features/support-access/SupportAccessPanel';

export default function SupportAccessPage() {
  return (
    <SessionScreen
      title="Quyền truy cập hỗ trợ Ship Dễ"
      intro="Chủ cửa hàng chủ động cấp quyền truy cập hỗ trợ có mục đích, giới hạn tối đa 72 giờ và có thể thu hồi ngay lập tức."
    >
      {(token, onSessionInvalid) => (
        <SupportAccessPanel token={token} onSessionInvalid={onSessionInvalid} />
      )}
    </SessionScreen>
  );
}
