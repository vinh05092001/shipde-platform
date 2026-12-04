import { ClaimCaseScreen } from '@/features/claim-submit/ClaimCaseScreen';

/** SCR-CASE-01 by claim id (FEAT-CLM-03 Slice B, D9). */
export default async function ClaimCaseRoute({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <ClaimCaseScreen claimId={id} />;
}
