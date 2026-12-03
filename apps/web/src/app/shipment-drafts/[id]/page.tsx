import { ShipmentDraftPage } from '@/features/shipment-drafts';

export default async function ShipmentDraftRoute({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return (
    <main className="p-6">
      <ShipmentDraftPage id={id} />
    </main>
  );
}
