'use client';

import React, { useEffect, useRef, useState } from 'react';
import { RefreshCw, X } from 'lucide-react';
import { asImportRequestError } from './api';
import {
  detailErrorMessage,
  detailNote,
  fetchImportDetail,
  type ImportDetailView,
  latestOnly,
} from './detail-api';
import { IMPORT_STATUS_META, type ImportRequestError, type UploadOwner } from './import-state';
import { FOCUS_RING, Notice } from './ImportFeedback';
import { ImportCounts } from './ImportResultSummary';
import { ImportRows } from './ImportRows';
import { lockIfDenied } from './upload-store';

const DATE_TIME = new Intl.DateTimeFormat('vi-VN', {
  dateStyle: 'short',
  timeStyle: 'short',
  timeZone: 'Asia/Ho_Chi_Minh',
});

type DetailView =
  | { kind: 'loading' }
  | { kind: 'ready'; detail: ImportDetailView }
  | { kind: 'error'; error: ImportRequestError };

/** AC-COM-04-10d: one import with manual refresh, hash, revisions and its rows (D-B1c-1..3). */
export function ImportDetail({
  id,
  owner,
  onClose,
}: {
  id: string;
  owner: UploadOwner;
  onClose: () => void;
}) {
  const [view, setView] = useState<DetailView>({ kind: 'loading' });
  const [refreshing, setRefreshing] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const guard = useRef(latestOnly());

  useEffect(() => {
    void attempt; // Reload trigger only.
    const loads = guard.current;
    const ticket = loads.next();
    fetchImportDetail(owner.token, id)
      .then((detail) => {
        if (loads.isLatest(ticket)) setView({ kind: 'ready', detail });
      })
      .catch((thrown) => {
        const error = asImportRequestError(thrown);
        if (!loads.isLatest(ticket) || lockIfDenied(owner, error)) return;
        setView({ kind: 'error', error });
      })
      .finally(() => {
        if (loads.isLatest(ticket)) setRefreshing(false);
      });
    return loads.cancel;
  }, [id, owner, attempt]);

  const refresh = () => {
    setRefreshing(true);
    setAttempt((n) => n + 1);
  };

  return (
    <section
      aria-labelledby="import-detail-heading"
      data-testid="import-detail"
      className="space-y-4 border-t border-[var(--border-subtle)] pt-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="import-detail-heading" className="text-base font-semibold">
          Chi tiết lượt nhập
        </h2>
        <div className="flex gap-2">
          <button
            type="button"
            data-testid="import-detail-refresh"
            className={`btn-secondary ${FOCUS_RING}`}
            disabled={refreshing || view.kind === 'loading'}
            onClick={refresh}
          >
            <RefreshCw aria-hidden="true" className="h-4 w-4" />
            <span>{refreshing ? 'Đang làm mới…' : 'Làm mới'}</span>
          </button>
          <button type="button" className={`btn-secondary ${FOCUS_RING}`} onClick={onClose}>
            <X aria-hidden="true" className="h-4 w-4" />
            <span>Đóng</span>
          </button>
        </div>
      </div>
      {view.kind === 'loading' && (
        <p role="status" className="text-sm text-[var(--text-secondary)]">
          Đang tải chi tiết lượt nhập…
        </p>
      )}
      {view.kind === 'error' && (
        <Notice
          testId="import-detail-error"
          title={detailErrorMessage(view.error, 'tải được chi tiết lượt nhập')}
          correlationId={view.error.correlationId}
          onRetry={refresh}
        />
      )}
      {view.kind === 'ready' && <DetailBody detail={view.detail} />}
      {view.kind === 'ready' && <ImportRows id={id} owner={owner} refreshKey={attempt} />}
    </section>
  );
}

function DetailBody({ detail }: { detail: ImportDetailView }) {
  const meta = IMPORT_STATUS_META[detail.status];
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm font-semibold">
          <span className="font-mono">{detail.file_name}</span> (phiên bản{' '}
          <span className="tabular-nums">{detail.revision}</span>)
        </p>
        <span data-testid="import-detail-status" className={meta.badge}>
          {meta.label}
        </span>
      </div>
      <ImportCounts result={detail} testId="import-detail-counts" />
      <dl className="space-y-1 text-sm">
        <div>
          <dt className="text-xs text-[var(--text-muted)]">Mã băm SHA-256 của tệp</dt>
          <dd data-testid="import-detail-hash" className="font-mono break-all">
            {detail.file_hash}
          </dd>
        </div>
        <div className="text-xs text-[var(--text-secondary)] tabular-nums">
          Tạo lúc {DATE_TIME.format(new Date(detail.created_at))} · cập nhật lúc{' '}
          {DATE_TIME.format(new Date(detail.updated_at))}
        </div>
      </dl>
      <p data-testid="import-detail-note" className="text-sm">
        {detailNote(detail)}
      </p>
      <Revisions detail={detail} />
    </div>
  );
}

function Revisions({ detail }: { detail: ImportDetailView }) {
  return (
    <div className="space-y-1">
      <h3 className="text-sm font-semibold">Các phiên bản</h3>
      <ul data-testid="import-revisions" className="space-y-1 text-sm">
        {detail.revisions.map((rev) => (
          <li key={rev.id} data-testid="import-revision" className="flex flex-wrap gap-x-3">
            <span className="tabular-nums">Phiên bản {rev.revision}</span>
            <span className={IMPORT_STATUS_META[rev.status].badge}>
              {IMPORT_STATUS_META[rev.status].label}
            </span>
            <span className="font-mono">{rev.file_name}</span>
            <span className="tabular-nums text-[var(--text-secondary)]">
              {rev.valid_rows}/{rev.total_rows} hợp lệ ·{' '}
              {DATE_TIME.format(new Date(rev.created_at))}
            </span>
            {rev.id === detail.id && <span className="text-[var(--text-muted)]">(đang xem)</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}
