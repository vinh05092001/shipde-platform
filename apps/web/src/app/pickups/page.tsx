import { PermissionGate } from '@/components/shell/PermissionGate';
import { PickupRequestsPage } from '@/features/pickup-requests/PickupRequestsPage';

/**
 * SCR-PICK-01: one date's pickup requests with cancel (FEAT-PUP-01 Slice B1). The pickup-requests
 * API needs shipment:print_handover (PICKUP_PERMISSION); other roles get the denied state.
 */
export default function PickupsRoute() {
  return (
    <PermissionGate
      title="Yêu cầu lấy hàng"
      permission="shipment:print_handover"
      message="Bạn không có quyền xem yêu cầu lấy hàng. Liên hệ chủ shop để được cấp quyền."
    >
      <PickupRequestsPage />
    </PermissionGate>
  );
}
