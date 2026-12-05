import type { Metadata } from 'next';
import { ShipmentTrackingScreen } from '@/features/tracking/ShipmentTrackingScreen';

export const metadata: Metadata = {
  title: 'Hành trình vận đơn | Ship Dễ',
  referrer: 'no-referrer',
};

/** SCR-TRACK-01 by shipment id (FEAT-TRK-04 Slice B, D11); lookup by waybill is a later slice. */
export default async function ShipmentTrackingRoute({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <ShipmentTrackingScreen shipmentId={id} />;
}
