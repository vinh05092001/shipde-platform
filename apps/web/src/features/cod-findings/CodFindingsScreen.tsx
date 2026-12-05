'use client';

import { useParams } from 'next/navigation';
import { CodFindingsPanel } from './CodFindingsPanel';

export function CodFindingsScreen() {
  const params = useParams<{ id?: string | string[] }>();
  const rawId = params?.id;
  const importId = Array.isArray(rawId) ? (rawId[0] ?? '') : (rawId ?? '');
  return <CodFindingsPanel importId={importId} />;
}
