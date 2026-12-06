import { ReturnDirectEvidencePanel } from '@/features/return-direct-evidence/ReturnDirectEvidencePanel';

export default async function ReturnDirectEvidencePage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <ReturnDirectEvidencePanel returnId={id} />;
}
