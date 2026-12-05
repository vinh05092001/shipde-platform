import { ShipmentCarrierSwitchScreen } from '@/features/carrier-switch/ShipmentCarrierSwitchScreen';

export default async function ShipmentCarrierSwitchRoute({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <ShipmentCarrierSwitchScreen shipmentId={id} />;
}
