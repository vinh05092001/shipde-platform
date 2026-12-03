import { ShipmentTrackingScreen } from '@/features/tracking/ShipmentTrackingScreen';

/** SCR-TRACK-01 by shipment id (FEAT-TRK-04 Slice B, D11); lookup by waybill is a later slice. */
export default async function ShipmentTrackingRoute({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <ShipmentTrackingScreen shipmentId={id} />;
}
