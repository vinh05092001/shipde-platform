'use client';

import { useParams } from 'next/navigation';
import { FeeDiscrepancyPanel } from './FeeDiscrepancyPanel';

export function FeeDiscrepancyScreen() {
  const params = useParams<{ id?: string | string[] }>();
  const rawId = params?.id;
  const shipmentId = Array.isArray(rawId) ? (rawId[0] ?? '') : (rawId ?? '');
  return <FeeDiscrepancyPanel shipmentId={shipmentId} />;
}
