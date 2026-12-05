import { WeightFindingsPage } from '@/features/weight-findings';

export default async function WeightFindingsRoute({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return (
    <main className="p-6">
      <WeightFindingsPage importId={id} />
    </main>
  );
}
