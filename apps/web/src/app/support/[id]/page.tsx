import { PermissionGate } from '@/components/shell/PermissionGate';
import { SupportRequestPage } from '@/features/support';

/** The support API needs support:request_read and refuses platform admins (no shop). */
export default async function SupportRequestRoute({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return (
    <PermissionGate
      title="Yêu cầu hỗ trợ"
      permission="support:request_read"
      message="Bạn không có quyền xem yêu cầu hỗ trợ. Liên hệ chủ shop để được cấp quyền."
    >
      <main className="p-6">
        <SupportRequestPage id={id} />
      </main>
    </PermissionGate>
  );
}
