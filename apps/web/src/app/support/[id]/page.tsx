import { SupportRequestPage } from '@/features/support';

export default async function SupportRequestRoute({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return (
    <main className="p-6">
      <SupportRequestPage id={id} />
    </main>
  );
}
