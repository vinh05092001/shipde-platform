import { PermissionGate } from '@/components/shell/PermissionGate';
import { LiveQuotesPanel } from '@/features/live-quotes/LiveQuotesPanel';

/** POST /api/v1/live-quotes requires shipment:quote_carrier; other roles get the denied state. */
export default function LiveQuotesPage() {
  return (
    <PermissionGate
      title="Hỏi báo giá trực tiếp"
      permission="shipment:quote_carrier"
      message="Bạn không có quyền tra cứu giá cước. Liên hệ chủ shop để được cấp quyền."
    >
      <LiveQuotesPanel />
    </PermissionGate>
  );
}
