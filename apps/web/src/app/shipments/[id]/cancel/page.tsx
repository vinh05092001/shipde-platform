import { PermissionGate } from '@/components/shell/PermissionGate';
import { ShipmentCancelPage } from '@/features/shipment-cancel/ShipmentCancelPage';

/** SCR-SHIP-01 cancel action on its own route until the shipment detail page exists (FEAT-SHP-06 D11). */
export default async function ShipmentCancelRoute({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return (
    <PermissionGate
      title="Hủy vận đơn"
      permission="shipment:cancel_redeliver"
      message="Thiếu quyền hủy vận đơn. Liên hệ chủ shop để được cấp quyền."
    >
      <ShipmentCancelPage shipmentId={id} />
    </PermissionGate>
  );
}
