import { ShipmentFindingsScreen } from '@/features/audit-findings/ShipmentFindingsScreen';

/** A waybill's audit findings panel (FEAT-AUD-07 Slice B, D7), by shipment id. */
export default async function ShipmentFindingsRoute({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <ShipmentFindingsScreen shipmentId={id} />;
}
