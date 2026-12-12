import { ShipmentDraftPage } from '@/features/shipment-drafts';
import { comparisonChoice } from '@/features/shipment-create/comparison-choice';

export default async function ShipmentDraftRoute({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id } = await params;
  return (
    <main className="p-6">
      <ShipmentDraftPage id={id} choice={comparisonChoice(await searchParams)} />
    </main>
  );
}
