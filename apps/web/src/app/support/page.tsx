import { Suspense } from 'react';
import { PermissionGate } from '@/components/shell/PermissionGate';
import { SupportList } from '@/features/support';

/** The support API needs support:request_read and refuses platform admins (no shop). */
export default function SupportListPage() {
  return (
    <PermissionGate
      title="Yêu cầu hỗ trợ"
      permission="support:request_read"
      message="Bạn không có quyền xem yêu cầu hỗ trợ. Liên hệ chủ shop để được cấp quyền."
    >
      <main className="p-6">
        {/* The list reads its filters from the address. */}
        <Suspense fallback={null}>
          <SupportList />
        </Suspense>
      </main>
    </PermissionGate>
  );
}
