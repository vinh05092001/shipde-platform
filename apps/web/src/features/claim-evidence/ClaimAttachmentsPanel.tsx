'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { CorrelationId, LoadingPanel } from '@/components/notifications/StatePanels';
import {
  ownerChangeIn,
  ownerEpoch,
  screenOwner,
  stillOwns,
} from '../claim-policies/session-request';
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

type FileState =
  | { kind: 'loading' }
  | { kind: 'ready'; listing: ReturnEvidenceListPage }
  | { kind: 'failed'; page: number; failure: EvidenceReadError }
  | { kind: 'replaced' };

export function ClaimAttachmentsPanel({
  token,
  claimId,
  onSessionInvalid,
}: {
  token: string;
  claimId: string;
  onSessionInvalid: (correlationId: string) => void;
}) {
  const [owner] = useState(() => screenOwner(token));
  const [state, setState] = useState<FileState>(owner ? { kind: 'loading' } : { kind: 'replaced' });
  const [downloading, setDownloading] = useState<string | null>(null);
  const [downloadError, setDownloadError] = useState<EvidenceReadError | null>(null);
  const current = useRef<AbortController | null>(null);
  const title = useRef<HTMLHeadingElement>(null);

  const replaced = useCallback(() => {
    current.current?.abort();
    setDownloading(null);
    setDownloadError(null);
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
    };
  }, [read, replaced]);

  const navigate = (page: number) => {
    title.current?.focus();
    setDownloadError(null);
    setState({ kind: 'loading' });
    read(page);
  };

  const download = async (item: ReturnEvidenceItem, page: number) => {
    if (!owner || downloading || item.clearance !== 'cleared') return;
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
          <FileError failure={state.failure} />
          {retryable && (
            <button type="button" className="btn-secondary" onClick={() => navigate(state.page)}>
              Thử tải lại danh sách tệp
            </button>
          )}
        </div>
      )}
      {downloadError && <FileError failure={downloadError} />}
      {listing && (
        <>
          {(listing.page > 1 || listing.total > PAGE_SIZE) && (
            <nav aria-label="Phân trang tệp đính kèm" className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                className="btn-secondary"
                disabled={downloading !== null || listing.page === 1}
                onClick={() => navigate(listing.page - 1)}
              >
                Trang trước
              </button>
              <p className="text-(--text-muted)">Trang {listing.page}</p>
              <button
                type="button"
                className="btn-secondary"
                disabled={downloading !== null || listing.page * PAGE_SIZE >= listing.total}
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
                  {item.clearance === 'cleared' ? (
                    <button
                      type="button"
                      className="btn-secondary"
                      aria-label={`Tải tệp ${item.fileName}`}
                      disabled={downloading !== null}
                      onClick={() => void download(item, listing.page)}
                    >
                      {downloading === item.id ? 'Đang tải…' : 'Tải tệp'}
                    </button>
                  ) : (
                    <span className="text-(--text-muted)">Chưa được phép tải</span>
                  )}
                </li>
              ))}
            </ul>
          )}
        </>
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

function FileError({ failure }: { failure: EvidenceReadError }) {
  return (
    <div
      role="alert"
      className="rounded-lg border border-(--status-risk-border) bg-(--status-risk-bg) p-3"
    >
      <p className="text-(--status-risk-text)">{MESSAGES[failure.kind]}</p>
      <CorrelationId value={failure.correlationId} />
    </div>
  );
}
