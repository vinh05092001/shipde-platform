import { PermissionGate } from '@/components/shell/PermissionGate';
import { BulkLabelPrintScreen } from '@/features/labels/BulkLabelPrintScreen';

/**
 * SCR-LABEL-01 bulk print (FEAT-LBL-02 Slice B, D7.1): `?ids=<uuid>,<uuid>,...`, at most 50.
 * The label API needs shipment:print_handover (LABEL_PERMISSION); other roles get the denied state.
 */
export default async function BulkLabelPrintRoute({
  searchParams,
}: {
  searchParams: Promise<{ ids?: string | string[] }>;
}) {
  const { ids } = await searchParams;
  return (
    <PermissionGate
      title="In nhãn hàng loạt"
      permission="shipment:print_handover"
      message="Bạn không có quyền in nhãn vận đơn. Liên hệ chủ shop để được cấp quyền."
    >
      <BulkLabelPrintScreen rawIds={Array.isArray(ids) ? ids.join(',') : (ids ?? '')} />
    </PermissionGate>
  );
}
