'use client';

import { Download } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { saveBlob } from '@/features/raw-imports/raw-import-download';
import { asImportRequestError } from './api';
import { detailErrorMessage, fetchImportIssues } from './detail-api';
import type { ImportRequestError, UploadOwner } from './import-state';
import { FOCUS_RING, Notice } from './ImportFeedback';
import { currentOwner, lockIfDenied } from './upload-store';

type State = { kind: 'idle' | 'pending' | 'saved' } | { kind: 'error'; error: ImportRequestError };

export function ImportIssuesDownload({ id, owner }: { id: string; owner: UploadOwner }) {
  const [state, setState] = useState<State>({ kind: 'idle' });
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);

  const ownsSession = () => {
    const live = currentOwner();
    return live?.token === owner.token && live.merchantId === owner.merchantId;
  };

  const download = async () => {
    if (pending.current || !ownsSession()) return;
    const job = new AbortController();
    pending.current = job;
    setState({ kind: 'pending' });
    try {
      const blob = await fetchImportIssues(owner.token, id, job.signal);
      if (job.signal.aborted || !ownsSession()) return;
      saveBlob(blob, `issues_${id}.csv`);
      setState({ kind: 'saved' });
    } catch (cause) {
      if (job.signal.aborted || !ownsSession()) return;
      const error = asImportRequestError(cause);
      if (!lockIfDenied(owner, error)) setState({ kind: 'error', error });
    } finally {
      pending.current = null;
    }
  };

  return (
    <div className="flex flex-col items-start gap-2">
      <button
        type="button"
        className={`btn-secondary ${FOCUS_RING}`}
        disabled={state.kind === 'pending'}
        onClick={() => void download()}
      >
        <Download aria-hidden="true" className="h-4 w-4" />
        {state.kind === 'pending' ? 'Đang tải CSV…' : 'Tải CSV lỗi và cảnh báo'}
      </button>
      {state.kind === 'saved' && (
        <p role="status" className="text-sm">
          Đã gửi tệp CSV xuống trình duyệt.
        </p>
      )}
      {state.kind === 'error' && (
        <Notice
          testId="import-issues-error"
          title={detailErrorMessage(state.error, 'tải được CSV lỗi và cảnh báo')}
          correlationId={state.error.correlationId}
          onRetry={() => void download()}
        />
      )}
    </div>
  );
}
