'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { CorrelationId, LoadingPanel } from '@/components/notifications/StatePanels';
import {
  ownerChangeIn,
  ownerEpoch,
  screenOwner,
  stillOwns,
} from '../claim-policies/session-request';
import { deleteClaimAttachment, EvidenceDeleteError } from '../return-evidence/evidence-delete-api';
import { EvidenceDeleteDialog } from '../return-evidence/EvidenceDeleteDialog';
import {
  downloadClaimAttachment,
  EvidenceReadError,
  listClaimAttachments,
  type ReturnEvidenceItem,
  type ReturnEvidenceListPage,
  saveEvidenceBlob,
} from '../return-evidence/evidence-read-api';
import { ClaimAttachmentUpload } from './ClaimAttachmentUpload';

const PAGE_SIZE = 10;
const MESSAGES = {
  unauthenticated: 'Phiên đăng nhập đã hết hạn.',
  forbidden: 'Bạn không có quyền xem tệp đính kèm của khiếu nại này.',
  scope_forbidden: 'Tệp đính kèm nằm ngoài phạm vi được cấp.',
  not_found: 'Không tìm thấy hồ sơ khiếu nại hoặc tệp đính kèm.',
  not_cleared: 'Tệp chưa được phép tải.',
  rejected: 'Không thể mở yêu cầu tệp đính kèm này.',
  integrity_failed: 'Tệp không vượt qua bước kiểm tra toàn vẹn.',
  storage_unavailable: 'Chưa tải được tệp từ kho lưu trữ. Vui lòng thử lại.',
  unexpected_json: 'Máy chủ chưa trả về tệp. Vui lòng thử lại.',
  unavailable: 'Chưa nhận được dữ liệu tệp đính kèm. Vui lòng thử lại.',
};
const DELETE_MESSAGES: Record<EvidenceDeleteError['kind'], string> = {
  unauthenticated: MESSAGES.unauthenticated,
  forbidden: 'Bạn không có quyền xóa tệp đính kèm của khiếu nại này.',
  scope_forbidden: MESSAGES.scope_forbidden,
  not_found: MESSAGES.not_found,
  delete_pending: 'Tệp đang được xử lý xóa. Danh sách tệp sẽ được tải lại.',
  confirmation_required: 'Hãy xác nhận lại trước khi xóa tệp.',
  rejected: 'Yêu cầu xóa tệp chưa được chấp nhận.',
  storage_unavailable: 'Chưa xác nhận được kết quả xóa từ kho lưu trữ.',
  unknown: 'Chưa xác nhận được kết quả xóa. Hãy kiểm tra danh sách tệp đã tải lại.',
};

type FileState =
  | { kind: 'loading' }
  | { kind: 'ready'; listing: ReturnEvidenceListPage }
  | { kind: 'failed'; page: number; failure: EvidenceReadError; message?: string }
  | { kind: 'replaced' };

export function ClaimAttachmentsPanel({
  token,
  claimId,
  onSessionInvalid,
  onForbidden,
}: {
  token: string;
  claimId: string;
  onSessionInvalid: (correlationId: string) => void;
  /** Told when the list read answers 403, so the case screen can hide actions it cannot take. */
  onForbidden?: (forbidden: boolean) => void;
}) {
  const [owner] = useState(() => screenOwner(token));
  const [state, setState] = useState<FileState>(owner ? { kind: 'loading' } : { kind: 'replaced' });
  const [downloading, setDownloading] = useState<string | null>(null);
  const [downloadError, setDownloadError] = useState<EvidenceReadError | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ReturnEvidenceItem | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteFeedback, setDeleteFeedback] = useState<{
    message: string;
    correlationId: string;
    failed: boolean;
  } | null>(null);
  const current = useRef<AbortController | null>(null);
  const currentDelete = useRef<AbortController | null>(null);
  const title = useRef<HTMLHeadingElement>(null);

  const replaced = useCallback(() => {
    current.current?.abort();
    currentDelete.current?.abort();
    currentDelete.current = null;
    setDownloading(null);
    setDownloadError(null);
    setDeleteTarget(null);
    setDeleting(false);
    setDeleteFeedback(null);
    setState({ kind: 'replaced' });
  }, []);

  const read = useCallback(
    (page: number) => {
      current.current?.abort();
      const request = new AbortController();
      current.current = request;
      const since = ownerEpoch();
      if (!owner || !stillOwns(owner, since)) return;
      void listClaimAttachments(owner, claimId, { page, pageSize: PAGE_SIZE }, request.signal)
        .then((listing) => {
          if (request.signal.aborted) return;
          if (!stillOwns(owner, since)) return replaced();
          setState({ kind: 'ready', listing });
        })
        .catch((error: unknown) => {
          if (request.signal.aborted) return;
          if (!stillOwns(owner, since)) return replaced();
          const failure =
            error instanceof EvidenceReadError ? error : new EvidenceReadError('unavailable', '');
          setState({ kind: 'failed', page, failure });
          if (failure.kind === 'unauthenticated') onSessionInvalid(failure.correlationId);
        });
    },
    [claimId, onSessionInvalid, owner, replaced]
  );

  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (ownerChangeIn(event)) replaced();
    };
    window.addEventListener('storage', onStorage);
    read(1);
    return () => {
      window.removeEventListener('storage', onStorage);
      current.current?.abort();
      currentDelete.current?.abort();
      currentDelete.current = null;
    };
  }, [read, replaced]);

  const settled =
    state.kind === 'ready'
      ? 'allowed'
      : state.kind === 'failed'
        ? state.failure.kind === 'forbidden' || state.failure.kind === 'scope_forbidden'
          ? 'forbidden'
          : 'allowed'
        : null;
  useEffect(() => {
    if (settled) onForbidden?.(settled === 'forbidden');
  }, [settled, onForbidden]);

  const navigate = (page: number) => {
    title.current?.focus();
    setDownloadError(null);
    setState({ kind: 'loading' });
    read(page);
  };

  const download = async (item: ReturnEvidenceItem, page: number) => {
    if (!owner || downloading || deleteTarget || item.clearance !== 'cleared') return;
    const since = ownerEpoch();
    if (!stillOwns(owner, since)) return replaced();
    current.current?.abort();
    const request = new AbortController();
    current.current = request;
    setDownloading(item.id);
    setDownloadError(null);
    try {
      const file = await downloadClaimAttachment(owner.token, claimId, item, request.signal);
      if (request.signal.aborted) return;
      if (!stillOwns(owner, since)) return replaced();
      saveEvidenceBlob(file.blob, file.fileName);
    } catch (error) {
      if (request.signal.aborted) return;
      if (!stillOwns(owner, since)) return replaced();
      const failure =
        error instanceof EvidenceReadError ? error : new EvidenceReadError('unavailable', '');
      if (failure.kind === 'unauthenticated') {
        onSessionInvalid(failure.correlationId);
      } else if (failure.kind === 'forbidden' || failure.kind === 'scope_forbidden') {
        setState({ kind: 'failed', page, failure });
      } else {
        setDownloadError(failure);
      }
    } finally {
      if (!request.signal.aborted) setDownloading(null);
    }
  };

  const listing = state.kind === 'ready' ? state.listing : null;
  const confirmDelete = async () => {
    if (!owner || !listing || !deleteTarget || currentDelete.current) return;
    const since = ownerEpoch();
    if (!stillOwns(owner, since)) return replaced();
    const request = new AbortController();
    const page = listing.page;
    currentDelete.current = request;
    setDeleting(true);
    setDownloadError(null);
    setDeleteFeedback(null);
    try {
      const result = await deleteClaimAttachment(
        owner.token,
        claimId,
        deleteTarget.id,
        true,
        request.signal
      );
      if (request.signal.aborted) return;
      if (!stillOwns(owner, since)) return replaced();
      setDeleteFeedback({
        message: 'Đã xóa tệp đính kèm.',
        correlationId: result.correlationId,
        failed: false,
      });
      navigate(page > 1 && listing.items.length === 1 ? page - 1 : page);
    } catch (error) {
      if (request.signal.aborted) return;
      if (!stillOwns(owner, since)) return replaced();
      const failure =
        error instanceof EvidenceDeleteError ? error : new EvidenceDeleteError('unknown', '');
      const { kind, correlationId } = failure;
      if (kind === 'unauthenticated') {
        onSessionInvalid(correlationId);
        return;
      }
      if (kind === 'forbidden' || kind === 'scope_forbidden') {
        current.current?.abort();
        setState({
          kind: 'failed',
          page,
          failure: new EvidenceReadError(kind, correlationId),
          message: DELETE_MESSAGES[kind],
        });
        return;
      }
      setDeleteFeedback({ message: DELETE_MESSAGES[kind], correlationId, failed: true });
      if (
        kind === 'not_found' ||
        kind === 'unknown' ||
        kind === 'delete_pending' ||
        kind === 'storage_unavailable'
      ) {
        navigate(page);
      }
    } finally {
      if (!request.signal.aborted) {
        currentDelete.current = null;
        setDeleting(false);
        setDeleteTarget(null);
      }
    }
  };

  const retryable = state.kind === 'failed' && state.failure.kind === 'unavailable';
  return (
    <section
      aria-labelledby="claim-attachments-title"
      className="modern-card space-y-3 p-5 text-sm"
    >
      <h2 id="claim-attachments-title" ref={title} tabIndex={-1} className="text-lg font-semibold">
        Tệp đính kèm khiếu nại
      </h2>
      {state.kind === 'loading' && <LoadingPanel label="Đang tải tệp đính kèm" />}
      {state.kind === 'replaced' && (
        <p role="status" className="text-(--text-muted)">
          Phiên làm việc đã thay đổi. Hãy mở lại hồ sơ để xem tệp.
        </p>
      )}
      {state.kind === 'failed' && (
        <div className="space-y-2">
          <FileError failure={state.failure} message={state.message} />
          {retryable && (
            <button type="button" className="btn-secondary" onClick={() => navigate(state.page)}>
              Thử tải lại danh sách tệp
            </button>
          )}
        </div>
      )}
      {downloadError && <FileError failure={downloadError} />}
      {deleteFeedback && (
        <div
          role={deleteFeedback.failed ? 'alert' : 'status'}
          className="space-y-1 rounded-lg border border-(--border-subtle) bg-(--bg-subtle) p-3"
        >
          <p
            className={
              deleteFeedback.failed ? 'text-(--status-risk-text)' : 'text-(--status-ok-text)'
            }
          >
            {deleteFeedback.message}
          </p>
          <CorrelationId value={deleteFeedback.correlationId} />
        </div>
      )}
      {listing && (
        <>
          {(listing.page > 1 || listing.total > PAGE_SIZE) && (
            <nav aria-label="Phân trang tệp đính kèm" className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                className="btn-secondary"
                disabled={downloading !== null || deleteTarget !== null || listing.page === 1}
                onClick={() => navigate(listing.page - 1)}
              >
                Trang trước
              </button>
              <p className="text-(--text-muted)">Trang {listing.page}</p>
              <button
                type="button"
                className="btn-secondary"
                disabled={
                  downloading !== null ||
                  deleteTarget !== null ||
                  listing.page * PAGE_SIZE >= listing.total
                }
                onClick={() => navigate(listing.page + 1)}
              >
                Trang sau
              </button>
            </nav>
          )}
          {listing.items.length === 0 ? (
            <p className="text-(--text-muted)">
              {listing.page === 1 ? 'Chưa có tệp đính kèm.' : 'Không có tệp ở trang này.'}
            </p>
          ) : (
            <ul className="divide-y divide-(--border-subtle) border-y border-(--border-subtle)">
              {listing.items.map((item) => (
                <li
                  key={item.id}
                  className="flex flex-wrap items-center justify-between gap-2 py-3"
                >
                  <div className="min-w-0">
                    <p className="wrap-break-word font-semibold">{item.fileName}</p>
                    <p className="text-(--text-muted)">
                      {new Intl.NumberFormat('vi-VN').format(item.fileSize)} byte
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {item.clearance === 'cleared' ? (
                      <button
                        type="button"
                        className="btn-secondary"
                        aria-label={`Tải tệp ${item.fileName}`}
                        disabled={downloading !== null || deleteTarget !== null}
                        onClick={() => void download(item, listing.page)}
                      >
                        {downloading === item.id ? 'Đang tải…' : 'Tải tệp'}
                      </button>
                    ) : (
                      <span className="text-(--text-muted)">Chưa được phép tải</span>
                    )}
                    <button
                      type="button"
                      className="btn-secondary"
                      aria-label={`Xóa tệp ${item.fileName}`}
                      disabled={downloading !== null}
                      onClick={() => {
                        setDeleteFeedback(null);
                        setDeleteTarget(item);
                      }}
                    >
                      Xóa tệp
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      {deleteTarget && (
        <EvidenceDeleteDialog
          scope="claim"
          target={{ mode: 'single', items: [deleteTarget] }}
          deleting={deleting}
          onConfirm={() => void confirmDelete()}
          onCancel={() => setDeleteTarget(null)}
        />
      )}
      {owner && (
        <ClaimAttachmentUpload
          owner={owner}
          claimId={claimId}
          allowed={listing !== null}
          onSessionInvalid={onSessionInvalid}
          onUploaded={() => read(1)}
        />
      )}
    </section>
  );
}

function FileError({ failure, message }: { failure: EvidenceReadError; message?: string }) {
  return (
    <div
      role="alert"
      className="rounded-lg border border-(--status-risk-border) bg-(--status-risk-bg) p-3"
    >
      <p className="text-(--status-risk-text)">{message ?? MESSAGES[failure.kind]}</p>
      <CorrelationId value={failure.correlationId} />
    </div>
  );
}
