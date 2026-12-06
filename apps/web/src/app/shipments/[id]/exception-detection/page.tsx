import { ExceptionDetectionPanel } from '@/features/exception-detection/ExceptionDetectionPanel';

export default async function ShipmentExceptionDetectionPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <ExceptionDetectionPanel shipmentId={id} />;
}
