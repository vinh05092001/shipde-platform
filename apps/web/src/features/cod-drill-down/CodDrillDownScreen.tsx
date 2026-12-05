'use client';

import { useParams } from 'next/navigation';
import { CodDrillDownPanel } from './CodDrillDownPanel';

export function CodDrillDownScreen() {
  const params = useParams<{ id?: string | string[] }>();
  const rawId = params?.id;
  const shipmentId = Array.isArray(rawId) ? (rawId[0] ?? '') : (rawId ?? '');
  return <CodDrillDownPanel shipmentId={shipmentId} />;
}
