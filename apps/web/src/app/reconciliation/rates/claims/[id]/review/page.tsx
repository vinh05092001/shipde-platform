'use client';

import { useParams } from 'next/navigation';
import { ClaimPolicyReviewPanel } from '@/features/claim-policy-review/ClaimPolicyReviewPanel';

export default function ClaimPolicyReviewPage() {
  const params = useParams<{ id?: string }>();
  const id = typeof params?.id === 'string' ? params.id : '';
  return <ClaimPolicyReviewPanel policyId={id} />;
}
