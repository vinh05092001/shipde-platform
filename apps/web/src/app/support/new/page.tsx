import { PermissionGate } from '@/components/shell/PermissionGate';
import { NewSupportRequest } from '@/features/support';

/** Creating a support request needs support:request_create and refuses platform admins (no shop). */
export default function NewSupportRequestPage() {
  return (
    <PermissionGate
      title="Gửi yêu cầu hỗ trợ"
      permission="support:request_create"
      message="Bạn không có quyền gửi yêu cầu hỗ trợ. Liên hệ chủ shop để được cấp quyền."
    >
      <main className="p-6">
        <NewSupportRequest />
      </main>
    </PermissionGate>
  );
}
