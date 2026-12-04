import { WaybillMatchPage } from '@/features/waybill-matching';

export default async function WaybillMatchRoute({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return (
    <main className="p-6">
      <WaybillMatchPage importId={id} />
    </main>
  );
}
