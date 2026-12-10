import { PermissionGate } from '@/components/shell/PermissionGate';
import { ExceptionAssignmentScreen } from '@/features/exception-assignment/ExceptionAssignmentScreen';

export default async function ExceptionAssignmentPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return (
    <PermissionGate title="Phân công xử lý sự cố giao hàng" permission="shipment:track_exceptions">
      <ExceptionAssignmentScreen caseId={id} />
    </PermissionGate>
  );
}
