'use client';

import { useParams } from 'next/navigation';
import { ManualMatchQueuePanel } from './ManualMatchQueuePanel';

export function ManualMatchQueueScreen() {
  const params = useParams<{ id?: string | string[] }>();
  const rawId = params?.id;
  const importId = Array.isArray(rawId) ? (rawId[0] ?? '') : (rawId ?? '');
  return <ManualMatchQueuePanel importId={importId} />;
}
