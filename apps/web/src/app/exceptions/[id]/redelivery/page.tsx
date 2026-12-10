import { PermissionGate } from '@/components/shell/PermissionGate';
import { ExceptionRedeliveryScreen } from '@/features/exception-redelivery/ExceptionRedeliveryScreen';

export default async function ExceptionRedeliveryRoute({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ version?: string | string[] }>;
}) {
  const { id } = await params;
  const query = await searchParams;
  const raw = Array.isArray(query.version) ? query.version[0] : query.version;
  const parsed = raw && /^[1-9]\d{0,9}$/.test(raw) ? Number(raw) : 1;
  return (
    <PermissionGate title="Yêu cầu giao lại đơn ngoại lệ" permission="shipment:cancel_redeliver">
      <PermissionGate title="Yêu cầu giao lại đơn ngoại lệ" permission="shipment:track_exceptions">
        <ExceptionRedeliveryScreen caseId={id} initialVersion={parsed} />
      </PermissionGate>
    </PermissionGate>
  );
}
