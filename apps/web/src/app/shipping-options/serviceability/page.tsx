'use client';

import { SessionScreen } from '@/features/cod-ledger/SessionScreen';
import { ServiceabilityPanel } from '@/features/serviceability/ServiceabilityPanel';

export default function ServiceabilityPage() {
  return (
    <SessionScreen
      title="Kiểm tra khả năng phục vụ hãng vận chuyển"
      intro="Đánh giá từng tài khoản và dịch vụ vận chuyển theo tuyến đường, kích thước kiện hàng, tiền thu hộ COD và nhóm hàng hóa trước khi lấy báo giá."
    >
      {(token, onSessionInvalid) => (
        <ServiceabilityPanel token={token} onSessionInvalid={onSessionInvalid} />
      )}
    </SessionScreen>
  );
}
