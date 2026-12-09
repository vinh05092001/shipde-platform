import { PermissionGate } from '@/components/shell/PermissionGate';
import { SourceOrderImportsPanel } from '@/features/source-order-imports/SourceOrderImportsPanel';

export default function SourceOrderImportsPage() {
  return (
    <PermissionGate
      title="Nhập đơn từ tệp"
      permission="order:view_create"
      message="Cần quyền tạo đơn hàng để nhập đơn từ tệp."
    >
      <SourceOrderImportsPanel />
    </PermissionGate>
  );
}
