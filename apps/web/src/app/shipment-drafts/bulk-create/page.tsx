import { PermissionGate } from '@/components/shell/PermissionGate';
import { BulkCreatePage } from '@/features/shipment-bulk-create/BulkCreatePage';

/** The bulk-create job API needs shipment:create_update (SHIPMENT_DRAFT_PERMISSION). */
export default function ShipmentBulkCreateRoute() {
  return (
    <PermissionGate
      title="Gửi tạo vận đơn hàng loạt"
      permission="shipment:create_update"
      message="Bạn không có quyền tạo vận đơn. Liên hệ chủ shop để được cấp quyền."
    >
      <main className="p-6">
        <BulkCreatePage />
      </main>
    </PermissionGate>
  );
}
