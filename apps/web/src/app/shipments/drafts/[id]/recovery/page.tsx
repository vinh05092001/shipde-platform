import { ShipmentRecoveryPage } from '@/features/shipment-recovery';

export default async function ShipmentRecoveryRoute({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return (
    <main className="p-6">
      <ShipmentRecoveryPage draftId={id} />
    </main>
  );
}
