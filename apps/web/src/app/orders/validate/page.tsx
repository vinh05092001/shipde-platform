'use client';

import { PermissionGate } from '@/components/shell/PermissionGate';
import { SessionScreen } from '@/features/cod-ledger/SessionScreen';
import { OrderValidatePanel } from '@/features/order-validation/OrderValidatePanel';

export default function OrderValidatePage() {
  return (
    <PermissionGate
      title="Kiểm tra đơn hàng"
      permission="order:view_create"
      message="Cần quyền tạo đơn hàng để kiểm tra đơn."
    >
      <SessionScreen
        title="Kiểm tra hợp lệ đơn hàng nguồn"
        intro="Kiểm tra trước các lỗi chặn, cam kết hàng cấm, trùng mã đơn và cảnh báo trùng lặp 24 giờ mà không lưu dữ liệu hay xóa nội dung đang nhập."
      >
        {(token, onSessionInvalid) => (
          <OrderValidatePanel key={token} token={token} onSessionInvalid={onSessionInvalid} />
        )}
      </SessionScreen>
    </PermissionGate>
  );
}
