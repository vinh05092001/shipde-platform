import { LateDeliveryPage } from '@/features/late-delivery';

export default async function LateDeliveryRoute({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return (
    <main className="p-6">
      <LateDeliveryPage importId={id} />
    </main>
  );
}
