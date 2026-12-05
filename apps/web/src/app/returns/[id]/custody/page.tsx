import { ReturnCustodyScreen } from '@/features/return-custody/ReturnCustodyScreen';

export default async function ReturnCustodyRoute({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <ReturnCustodyScreen returnId={id} />;
}
