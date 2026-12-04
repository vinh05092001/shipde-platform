import { ShipmentLabelScreen } from '@/features/labels/ShipmentLabelScreen';

/** SCR-LABEL-01 for one shipment (FEAT-LBL-01 Slice B, D9.1); bulk print is FEAT-LBL-02. */
export default async function ShipmentLabelRoute({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <ShipmentLabelScreen shipmentId={id} />;
}
