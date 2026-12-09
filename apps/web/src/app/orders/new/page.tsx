import { PermissionGate } from '@/components/shell/PermissionGate';
import { NewSourceOrder } from '@/features/orders/source-order';

/** POST /api/v1/orders requires order:view_create; view-only roles get the denied state. */
export default function NewSourceOrderPage() {
  return (
    <PermissionGate
      title="Tạo đơn"
      permission="order:view_create"
      message="Bạn không có quyền tạo đơn hàng. Liên hệ chủ shop để được cấp quyền."
    >
      <main className="p-6">
        <NewSourceOrder />
      </main>
    </PermissionGate>
  );
}
