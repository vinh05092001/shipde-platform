'use client';

import React, { useEffect, useRef, useState } from 'react';
import { Download } from 'lucide-react';
import { asImportRequestError } from './api';
import { fetchBranchTemplate, historyErrorMessage, TEMPLATE_FILE_NAME } from './history-api';
import type { ImportRequestError } from './import-state';
import { FOCUS_RING, Notice } from './ImportFeedback';
import { currentOwner, lockForOwner } from './upload-store';

type DownloadState =
  | { kind: 'idle' | 'pending' | 'saved' }
  | { kind: 'error'; error: ImportRequestError };

/** Hands the blob to the browser as a file; the object URL is revoked once the save started. */
function saveBlob(blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = TEMPLATE_FILE_NAME;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** AC-COM-04-10b: authenticated template download (D-B1b-5). */
export function TemplateDownload() {
  const [state, setState] = useState<DownloadState>({ kind: 'idle' });
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const download = async () => {
    const owner = currentOwner();
    if (!owner) return lockForOwner(null, { kind: 'session' });
    setState({ kind: 'pending' });
    try {
      const blob = await fetchBranchTemplate(owner.token);
      if (!mounted.current) return;
      saveBlob(blob);
      setState({ kind: 'saved' });
    } catch (thrown) {
      const error = asImportRequestError(thrown);
      if (error.status === 401 || error.status === 403) {
        const kind = error.status === 401 ? 'session' : 'forbidden';
        lockForOwner(owner, { kind, correlationId: error.correlationId });
      }
      if (mounted.current) setState({ kind: 'error', error });
    }
  };

  return (
    <section aria-labelledby="import-template-heading" className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 id="import-template-heading" className="text-base font-semibold">
            Tệp mẫu chi nhánh
          </h2>
          <p className="text-sm text-[var(--text-secondary)]">
            Điền dữ liệu vào tệp mẫu <span className="font-mono">{TEMPLATE_FILE_NAME}</span> rồi tải
            lên bên dưới.
          </p>
        </div>
        <button
          type="button"
          data-testid="template-download-button"
          className={`btn-secondary shrink-0 ${FOCUS_RING}`}
          disabled={state.kind === 'pending'}
          onClick={() => void download()}
        >
          <Download aria-hidden="true" className="h-4 w-4" />
          <span>{state.kind === 'pending' ? 'Đang tải tệp mẫu…' : 'Tải tệp mẫu CSV'}</span>
        </button>
      </div>
      <div aria-live="polite">
        {state.kind === 'saved' && (
          <p role="status" data-testid="template-download-status" className="text-sm">
            Đã tải xuống tệp mẫu <span className="font-mono">{TEMPLATE_FILE_NAME}</span>.
          </p>
        )}
        {state.kind === 'error' && (
          <Notice
            testId="template-download-error"
            title={historyErrorMessage(state.error, 'tải được tệp mẫu')}
            correlationId={state.error.correlationId}
            onRetry={() => void download()}
          />
        )}
      </div>
    </section>
  );
}
