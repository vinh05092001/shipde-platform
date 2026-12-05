'use client';

import { useParams } from 'next/navigation';
import { QuoteSnapshotPanel } from './QuoteSnapshotPanel';

export function QuoteSnapshotScreen() {
  const params = useParams<{ id?: string | string[] }>();
  const rawId = params?.id;
  const snapshotId = Array.isArray(rawId) ? (rawId[0] ?? '') : (rawId ?? '');
  return <QuoteSnapshotPanel snapshotId={snapshotId} />;
}
