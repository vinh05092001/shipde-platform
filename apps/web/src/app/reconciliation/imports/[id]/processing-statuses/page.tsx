import { ProcessingStatusPage } from '@/features/processing-status';

export default async function ProcessingStatusRoute({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return (
    <main className="p-6">
      <ProcessingStatusPage importId={id} />
    </main>
  );
}
