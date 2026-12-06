'use client';

import { useParams } from 'next/navigation';
import { RateContractDocumentDetailPanel } from '@/features/rate-contracts/RateContractDocumentDetailPanel';

export default function RateContractDocumentDetailPage() {
  const params = useParams<{ id?: string }>();
  const id = typeof params?.id === 'string' ? params.id : '';
  return <RateContractDocumentDetailPanel documentId={id} />;
}
