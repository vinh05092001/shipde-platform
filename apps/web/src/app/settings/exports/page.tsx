import { PermissionGate } from '@/components/shell/PermissionGate';
import { ExportHistory } from '@/features/exports/ExportHistory';

export default function ExportsSettingsPage() {
  return (
    <PermissionGate
      title="Lịch sử xuất dữ liệu"
      permission={['iam:manage_users', 'iam:shop_config', 'audit:view']}
    >
      <div className="mx-auto w-full max-w-6xl p-4 sm:p-6">
        <ExportHistory />
      </div>
    </PermissionGate>
  );
}
