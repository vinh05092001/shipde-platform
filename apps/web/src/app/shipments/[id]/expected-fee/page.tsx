import { ExpectedFeePanel } from '@/features/expected-fee/ExpectedFeePanel';

export default async function ShipmentExpectedFeePage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <ExpectedFeePanel shipmentId={id} />;
}
