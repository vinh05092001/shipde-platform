import { PermissionGate } from '@/components/shell/PermissionGate';
import { PickupCreatePage } from '@/features/pickup-requests/PickupCreatePage';

/**
 * SCR-PICK-01 create (FEAT-PUP-01 Slice B2, D16): `?ids=<uuid>,<uuid>,...`, at most 100.
 * POST /api/v1/pickup-requests requires shipment:print_handover (PICKUP_PERMISSION); other roles
 * get the denied state instead of a form the API would refuse.
 */
export default async function PickupCreateRoute({
  searchParams,
}: {
  searchParams: Promise<{ ids?: string | string[] }>;
}) {
  const { ids } = await searchParams;
  return (
    <PermissionGate
      title="Tạo yêu cầu lấy hàng"
      permission="shipment:print_handover"
      message="Bạn không có quyền tạo yêu cầu lấy hàng. Liên hệ chủ shop để được cấp quyền."
    >
      <PickupCreatePage rawIds={Array.isArray(ids) ? ids.join(',') : (ids ?? '')} />
    </PermissionGate>
  );
}
