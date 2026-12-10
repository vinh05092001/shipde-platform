'use client';

import React, { useEffect, useRef, useState } from 'react';
import type { ImportTemplateType } from '@shipde/contracts';
import { CheckCircle2, RefreshCw, X } from 'lucide-react';
import { asImportRequestError } from './api';
import {
  detailErrorMessage,
  detailNote,
  fetchImportDetail,
  type ImportDetailView,
  latestOnly,
} from './detail-api';
import {
  IMPORT_STATUS_META,
  IMPORT_TEMPLATE_LABEL,
  type ImportRequestError,
  type UploadOwner,
} from './import-state';
import { FOCUS_RING, Notice } from './ImportFeedback';
import { ImportIssuesDownload } from './ImportIssuesDownload';
import { ImportCounts } from './ImportResultSummary';
import { ImportRows } from './ImportRows';
import {
  asPromoteRequestError,
  canPromoteImport,
  promoteImport,
  promoteErrorCopy,
  shouldRefreshAfterPromoteError,
  type PromoteImportResult,
  type PromoteRequestError,
} from './promote-api';
import { PromoteImportDialog, type ReconcileFeedback } from './PromoteImportDialog';
import { currentOwner, getUploadSnapshot, lockForOwner, lockIfDenied } from './upload-store';

const DATE_TIME = new Intl.DateTimeFormat('vi-VN', {
  dateStyle: 'short',
  timeStyle: 'short',
  timeZone: 'Asia/Ho_Chi_Minh',
});

type DetailView =
  | { kind: 'loading' }
  | { kind: 'ready'; detail: ImportDetailView }
  | { kind: 'error'; error: ImportRequestError };

type PromoteSuccessState =
  | { readonly kind: 'committed'; readonly revision: number; readonly result: PromoteImportResult }
  | { readonly kind: 'reconciled'; readonly revision: number; readonly promotedAt: string | null };

const isSameOwner = (a: UploadOwner | null, b: UploadOwner) =>
  a !== null && a.token === b.token && a.merchantId === b.merchantId;

/** AC-COM-04-10d / Slice B1d: import detail, manual refresh, promotion, revisions and rows. */
export function ImportDetail({
  id,
  owner,
  onClose,
  onMutated,
  templateType,
}: {
  id: string;
  owner: UploadOwner;
  onClose: () => void;
  onMutated?: () => void;
  templateType: ImportTemplateType;
}) {
  const [view, setView] = useState<DetailView>({ kind: 'loading' });
  const [refreshing, setRefreshing] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [promoting, setPromoting] = useState(false);
  const [reconciling, setReconciling] = useState(false);
  const [promoteSuccess, setPromoteSuccess] = useState<PromoteSuccessState | null>(null);
  const [promoteError, setPromoteError] = useState<PromoteRequestError | null>(null);
  const [reconcileFeedback, setReconcileFeedback] = useState<ReconcileFeedback | null>(null);
  const guard = useRef(latestOnly());
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    void attempt; // Reload trigger only.
    const loads = guard.current;
    const ticket = loads.next();
    fetchImportDetail(owner.token, id, templateType)
      .then((detail) => {
        if (!loads.isLatest(ticket)) return;
        setView({ kind: 'ready', detail });
        if (detail.status === 'PROMOTED') {
          setPromoteError((prev) => {
            if (prev?.kind === 'uncertain') {
              setPromoteSuccess({
                kind: 'reconciled',
                revision: detail.revision,
                promotedAt: detail.promoted_at,
              });
              return null;
            }
            return prev;
          });
        }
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
  }, [id, owner, attempt, templateType]);

  const refresh = () => {
    setRefreshing(true);
    setReconcileFeedback(null);
    setAttempt((n) => n + 1);
  };

  const ensureOwnerActive = (): boolean => {
    const live = currentOwner();
    if (!live) {
      lockForOwner(null, { kind: 'session' });
      return false;
    }
    if (!isSameOwner(live, owner)) {
      getUploadSnapshot();
      return false;
    }
    return true;
  };

  const handleConfirmPromote = async () => {
    if (promoting || reconciling || view.kind !== 'ready' || !canPromoteImport(view.detail)) return;
    if (!ensureOwnerActive()) return;
    const targetRevision = view.detail.revision;
    setPromoting(true);
    setReconcileFeedback(null);
    try {
      const result = await promoteImport(owner.token, id);
      if (!mounted.current || !isSameOwner(currentOwner(), owner)) return;
      setPromoting(false);
      setConfirmOpen(false);
      setPromoteError(null);
      setPromoteSuccess({ kind: 'committed', revision: targetRevision, result });
      refresh();
      onMutated?.();
    } catch (thrown) {
      const error = asPromoteRequestError(thrown);
      if (!mounted.current || !isSameOwner(currentOwner(), owner)) return;
      setPromoting(false);
      if (error.kind === 'session') {
        lockForOwner(owner, { kind: 'session', correlationId: error.correlationId });
        return;
      }
      if (error.kind === 'forbidden') {
        lockForOwner(owner, { kind: 'forbidden', correlationId: error.correlationId });
        return;
      }
      if (error.kind === 'capability_off') {
        lockForOwner(owner, {
          kind: 'capability_off',
          capability: error.capability,
          correlationId: error.correlationId,
        });
        return;
      }
      if (error.kind === 'conflict' || error.kind === 'uncertain') {
        setPromoteError(error);
        return;
      }
      setConfirmOpen(false);
      setPromoteSuccess(null);
      setPromoteError(error);
      if (shouldRefreshAfterPromoteError(error)) {
        refresh();
        onMutated?.();
      }
    }
  };

  const handleReconcile = async () => {
    if (promoting || reconciling) return;
    if (!ensureOwnerActive()) return;
    setReconciling(true);
    setReconcileFeedback(null);
    try {
      const latest = await fetchImportDetail(owner.token, id, templateType);
      if (!mounted.current || !isSameOwner(currentOwner(), owner)) return;
      setReconciling(false);
      setView({ kind: 'ready', detail: latest });
      onMutated?.();
      if (latest.status === 'PROMOTED') {
        setConfirmOpen(false);
        setPromoteError(null);
        setPromoteSuccess({
          kind: 'reconciled',
          revision: latest.revision,
          promotedAt: latest.promoted_at,
        });
      } else if (canPromoteImport(latest)) {
        setReconcileFeedback({ kind: 'still_staged' });
      } else {
        setConfirmOpen(false);
        setPromoteError(null);
      }
    } catch (thrown) {
      const error = asImportRequestError(thrown);
      if (!mounted.current || !isSameOwner(currentOwner(), owner)) return;
      setReconciling(false);
      if (lockIfDenied(owner, error)) return;
      setReconcileFeedback({ kind: 'error', error });
    }
  };

  const eligible = view.kind === 'ready' && canPromoteImport(view.detail);
  const inlineRejected =
    promoteError && promoteError.kind !== 'conflict' && promoteError.kind !== 'uncertain'
      ? promoteError
      : null;
  const inlineUncertain =
    !confirmOpen && promoteError && promoteError.kind === 'uncertain' ? promoteError : null;
  const inlineConflict =
    !confirmOpen && promoteError && promoteError.kind === 'conflict' ? promoteError : null;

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
        <div className="flex flex-wrap gap-2">
          {eligible && (
            <button
              type="button"
              data-testid="import-promote-open"
              className={`btn-primary ${FOCUS_RING}`}
              disabled={promoting || reconciling || refreshing}
              onClick={() => {
                if (
                  promoteError &&
                  promoteError.kind !== 'uncertain' &&
                  promoteError.kind !== 'conflict'
                ) {
                  setPromoteError(null);
                }
                setConfirmOpen(true);
              }}
            >
              <CheckCircle2 aria-hidden="true" className="h-4 w-4" />
              <span>{promoting ? 'Đang áp dụng…' : 'Áp dụng phiên bản này'}</span>
            </button>
          )}
          <button
            type="button"
            data-testid="import-detail-refresh"
            className={`btn-secondary ${FOCUS_RING}`}
            disabled={refreshing || view.kind === 'loading' || promoting || reconciling}
            onClick={refresh}
          >
            <RefreshCw aria-hidden="true" className="h-4 w-4" />
            <span>{refreshing ? 'Đang làm mới…' : 'Làm mới'}</span>
          </button>
          <button
            type="button"
            className={`btn-secondary ${FOCUS_RING}`}
            disabled={promoting || reconciling}
            onClick={onClose}
          >
            <X aria-hidden="true" className="h-4 w-4" />
            <span>Đóng</span>
          </button>
        </div>
      </div>
      {promoteSuccess && (
        <PromoteSuccessBanner state={promoteSuccess} label={IMPORT_TEMPLATE_LABEL[templateType]} />
      )}
      {inlineRejected && (
        <Notice
          testId="import-promote-error"
          title={promoteErrorCopy(inlineRejected, templateType).title}
          correlationId={inlineRejected.correlationId}
        >
          <p>{promoteErrorCopy(inlineRejected, templateType).detail}</p>
        </Notice>
      )}
      {inlineConflict && (
        <Notice
          testId="import-promote-error"
          title={promoteErrorCopy(inlineConflict, templateType).title}
          correlationId={inlineConflict.correlationId}
          onRetry={eligible ? () => setConfirmOpen(true) : undefined}
        >
          <p>{promoteErrorCopy(inlineConflict, templateType).detail}</p>
        </Notice>
      )}
      {inlineUncertain && (
        <div
          role="alert"
          data-testid="import-promote-uncertain-inline"
          className="space-y-2 rounded-lg border border-[var(--status-warn-border)] bg-[var(--status-warn-bg)] p-4 text-sm text-[var(--text-primary)]"
        >
          <p className="font-semibold">{promoteErrorCopy(inlineUncertain, templateType).title}</p>
          <p>{promoteErrorCopy(inlineUncertain, templateType).detail}</p>
          {inlineUncertain.correlationId && (
            <p className="text-xs text-[var(--text-secondary)]">
              Mã tra cứu: <span className="font-mono">{inlineUncertain.correlationId}</span>
            </p>
          )}
          <div className="flex flex-wrap gap-2 pt-1">
            <button
              type="button"
              data-testid="import-promote-reconcile-inline"
              className={`btn-secondary ${FOCUS_RING}`}
              disabled={reconciling || promoting}
              onClick={() => void handleReconcile()}
            >
              {reconciling ? 'Đang kiểm tra…' : 'Kiểm tra lại trạng thái'}
            </button>
            {eligible && (
              <button
                type="button"
                className={`btn-primary ${FOCUS_RING}`}
                disabled={reconciling || promoting}
                onClick={() => setConfirmOpen(true)}
              >
                Mở lại xác nhận áp dụng
              </button>
            )}
          </div>
        </div>
      )}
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
      {view.kind === 'ready' && <DetailBody detail={view.detail} templateType={templateType} />}
      {view.kind === 'ready' && (view.detail.error_rows > 0 || view.detail.warning_rows > 0) && (
        <ImportIssuesDownload id={id} owner={owner} />
      )}
      {view.kind === 'ready' && <ImportRows id={id} owner={owner} refreshKey={attempt} />}
      {confirmOpen && view.kind === 'ready' && (
        <PromoteImportDialog
          detail={view.detail}
          templateType={templateType}
          pending={promoting}
          reconciling={reconciling}
          activeError={
            promoteError?.kind === 'conflict' || promoteError?.kind === 'uncertain'
              ? promoteError
              : null
          }
          reconcileFeedback={reconcileFeedback}
          onConfirm={() => void handleConfirmPromote()}
          onReconcile={() => void handleReconcile()}
          onClose={() => setConfirmOpen(false)}
        />
      )}
    </section>
  );
}

function PromoteSuccessBanner({ state, label }: { state: PromoteSuccessState; label: string }) {
  return (
    <div
      role="status"
      data-testid="import-promote-success"
      className="space-y-1 rounded-lg border border-[var(--status-ok-border)] bg-[var(--status-ok-bg)] p-4 text-sm text-[var(--text-primary)]"
    >
      <p className="font-semibold text-[var(--status-ok-text)]">
        Đã áp dụng phiên bản <span className="tabular-nums">{state.revision}</span> vào danh sách{' '}
        {label}
      </p>
      {state.kind === 'committed' ? (
        <>
          <p className="tabular-nums">
            Đã áp dụng {state.result.promoted_rows_count} dòng {label} lúc{' '}
            {DATE_TIME.format(new Date(state.result.promoted_at))}.
            {state.result.superseded_revisions_count > 0
              ? ` Có ${state.result.superseded_revisions_count} phiên bản đã áp dụng trước đó được chuyển sang trạng thái Đã thay thế.`
              : ' Không có phiên bản đã áp dụng trước đó bị thay thế.'}
          </p>
          {state.result.correlationId && (
            <p className="text-xs text-[var(--text-secondary)]">
              Mã tra cứu: <span className="font-mono">{state.result.correlationId}</span>
            </p>
          )}
        </>
      ) : (
        <p className="tabular-nums">
          Đã đối chiếu máy chủ: phiên bản này đã được áp dụng
          {state.promotedAt ? ` lúc ${DATE_TIME.format(new Date(state.promotedAt))}` : ''}.
        </p>
      )}
    </div>
  );
}

function DetailBody({
  detail,
  templateType,
}: {
  detail: ImportDetailView;
  templateType: ImportTemplateType;
}) {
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
      </dl>
      <p className="text-xs text-[var(--text-secondary)] tabular-nums">
        Tạo lúc {DATE_TIME.format(new Date(detail.created_at))} · cập nhật lúc{' '}
        {DATE_TIME.format(new Date(detail.updated_at))}
        {detail.promoted_at && (
          <span data-testid="import-detail-promoted-at">
            {' '}
            · áp dụng lúc {DATE_TIME.format(new Date(detail.promoted_at))}
          </span>
        )}
      </p>
      <p data-testid="import-detail-note" className="text-sm">
        {detailNote(detail, templateType)}
      </p>
      <Revisions detail={detail} />
    </div>
  );
}

function Revisions({ detail }: { detail: ImportDetailView }) {
  const supersededCount = detail.revisions.filter((rev) => rev.status === 'SUPERSEDED').length;
  return (
    <div className="space-y-1">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-sm font-semibold">Các phiên bản</h3>
        {supersededCount > 0 && (
          <span
            data-testid="import-revisions-superseded-count"
            className="text-xs text-[var(--text-secondary)] tabular-nums"
          >
            {supersededCount} phiên bản đã bị thay thế
          </span>
        )}
      </div>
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
              {rev.promoted_at && ` · áp dụng lúc ${DATE_TIME.format(new Date(rev.promoted_at))}`}
            </span>
            {rev.id === detail.id && <span className="text-[var(--text-muted)]">(đang xem)</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}
