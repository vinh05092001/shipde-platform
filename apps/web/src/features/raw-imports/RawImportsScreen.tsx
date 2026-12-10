'use client';

import React, { useCallback, useState } from 'react';
import Link from 'next/link';
import { CorrelationId } from '@/components/notifications/StatePanels';
import { EmptyState } from '@/components/ui/EmptyState';
import { RawImportLineagePanel } from './RawImportLineagePanel';
import { RawImportList } from './RawImportList';
import { RawImportUpload } from './RawImportUpload';
import type { RawImportApiError } from './raw-imports-api';
import { useRawImportDownload } from './useRawImportDownload';
import { useRawImportLineage } from './useRawImportLineage';
import { useRawImportList } from './useRawImportList';

/**
 * FEAT-IMP-01 Slices B1 to B3: the raw-file part of SCR-IMPORT-01 (D19, D23, D26). Every route needs
 * the same permission, so a 403 from any answer locks the whole screen (D22); a 401 goes to the page.
 */
export function RawImportsScreen({
  token,
  onSessionInvalid,
}: {
  token: string;
  onSessionInvalid: (error: RawImportApiError) => void;
}) {
  const [forbidden, setForbidden] = useState<RawImportApiError | null>(null);
  const onFailure = useCallback(
    (error: RawImportApiError) => {
      if (error.kind === 'forbidden') setForbidden(error);
      else if (error.kind === 'session' || error.kind === 'stale-session') onSessionInvalid(error);
    },
    [onSessionInvalid]
  );
  const list = useRawImportList(token, onFailure);
  const downloads = useRawImportDownload(token, onFailure);
  const lineage = useRawImportLineage(token, onFailure);

  if (forbidden) {
    return (
      <div role="alert" data-testid="state-forbidden">
        <EmptyState
          kind="forbidden"
          title="Bạn không có quyền xem nội dung này (403)"
          description={forbidden.message}
          action={
            <Link href="/" className="btn-secondary">
              Về bảng điều khiển
            </Link>
          }
        >
          <CorrelationId disclosure value={forbidden.correlationId} />
        </EmptyState>
      </div>
    );
  }
  return (
    <div className="space-y-6">
      <RawImportUpload token={token} onUploaded={list.reload} onFailure={onFailure} />
      <RawImportList list={list} downloads={downloads} history={lineage} />
      <RawImportLineagePanel lineage={lineage} files={list.page?.items ?? []} />
    </div>
  );
}
