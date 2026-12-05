'use client';

import { useParams } from 'next/navigation';
import { DuplicateDeductionsPanel } from './DuplicateDeductionsPanel';

export function DuplicateDeductionsScreen() {
  const params = useParams<{ id?: string | string[] }>();
  const rawId = params?.id;
  const importId = Array.isArray(rawId) ? (rawId[0] ?? '') : (rawId ?? '');
  return <DuplicateDeductionsPanel importId={importId} />;
}
