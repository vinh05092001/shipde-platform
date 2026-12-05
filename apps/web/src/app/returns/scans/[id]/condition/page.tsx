import { ReturnConditionScreen } from '@/features/return-condition/ReturnConditionScreen';

export default async function ReturnConditionRoute({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <ReturnConditionScreen receiptId={id} />;
}
