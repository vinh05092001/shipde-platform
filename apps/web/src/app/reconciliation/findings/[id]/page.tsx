import { FindingCaseScreen } from '@/features/finding-cases/FindingCaseScreen';

/** SCR-CASE-01 case panel of one reconciliation finding (FEAT-CAS-01 Slice B, D9). */
export default async function FindingCaseRoute({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <FindingCaseScreen findingId={id} />;
}
