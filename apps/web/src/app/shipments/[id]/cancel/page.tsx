import { ShipmentCancelPage } from '@/features/shipment-cancel/ShipmentCancelPage';

/** SCR-SHIP-01 cancel action on its own route until the shipment detail page exists (FEAT-SHP-06 D11). */
export default async function ShipmentCancelRoute({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <ShipmentCancelPage shipmentId={id} />;
}
