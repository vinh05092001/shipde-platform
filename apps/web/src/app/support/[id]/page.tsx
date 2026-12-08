import { SupportRequestPage } from '@/features/support';

export default async function SupportRequestRoute({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return (
    <div>
      <SupportRequestPage id={id} />
    </div>
  );
}
