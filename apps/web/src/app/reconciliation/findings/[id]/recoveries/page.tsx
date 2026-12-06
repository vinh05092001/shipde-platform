import { FindingCaseRecoveriesPanel } from '@/features/finding-case-recoveries/FindingCaseRecoveriesPanel';

export default async function FindingCaseRecoveriesPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <FindingCaseRecoveriesPanel findingId={id} />;
}
