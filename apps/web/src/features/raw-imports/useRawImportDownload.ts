'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { RawImport } from '@shipde/contracts';
import { clientRequestId } from '@/features/claim-policies/claim-policies-api';
import { downloadRawImport, saveBlob } from './raw-import-download';
import { RawImportApiError } from './raw-imports-api';

export type DownloadStatus =
  | { kind: 'idle' }
  | { kind: 'running'; record: RawImport }
  | { kind: 'saved'; record: RawImport }
  | { kind: 'failed'; record: RawImport; error: RawImportApiError };

/**
 * One download at a time for the raw file list (FEAT-IMP-01 B2, D23). The record is frozen when the
 * download starts, so "Thử lại" repeats exactly that download. An unmount aborts the request and
 * nothing is saved after it. Failures also go to `onFailure` (403 locks the screen, 401 signs out).
 */
export function useRawImportDownload(token: string, onFailure: (error: RawImportApiError) => void) {
  const [status, setStatus] = useState<DownloadStatus>({ kind: 'idle' });
  const running = useRef<AbortController | null>(null);
  const failure = useRef(onFailure);
  useEffect(() => {
    failure.current = onFailure;
  }, [onFailure]);
  useEffect(() => () => running.current?.abort(), []);

  const download = useCallback(
    (record: RawImport) => {
      if (running.current) return;
      const abort = new AbortController();
      running.current = abort;
      setStatus({ kind: 'running', record });
      downloadRawImport(token, record, abort.signal)
        .then(
          (blob) => {
            if (abort.signal.aborted) return;
            saveBlob(blob, record.file_name);
            setStatus({ kind: 'saved', record });
          },
          (caught: unknown) => {
            if (abort.signal.aborted) return;
            const error =
              caught instanceof RawImportApiError
                ? caught
                : new RawImportApiError('unavailable', clientRequestId());
            setStatus({ kind: 'failed', record, error });
            failure.current(error);
          }
        )
        .finally(() => {
          if (running.current === abort) running.current = null;
        });
    },
    [token]
  );

  return { status, download, busy: status.kind === 'running' };
}
