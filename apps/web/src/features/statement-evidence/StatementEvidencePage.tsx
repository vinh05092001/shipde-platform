'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { CorrelationId, LoadingPanel, SignInPanel } from '@/components/notifications/StatePanels';
import { useAuth } from '@/context/AuthContext';
import {
  ownerChangeIn,
  ownerEpoch,
  screenOwner,
  stillOwns,
} from '../claim-policies/session-request';
import {
  downloadStatementEvidence,
  EvidenceReadError,
  listStatementEvidence,
  type ReturnEvidenceItem,
  type ReturnEvidenceListPage,
  saveEvidenceBlob,
} from '../return-evidence/evidence-read-api';

import { ScopedEvidenceUpload } from '../return-evidence/ScopedEvidenceUpload';

const PAGE_SIZE = 10;
const messages = {
  unauthenticated: 'Phiên đăng nhập đã hết hạn.',
  forbidden: 'Bạn không có quyền xem tệp đính kèm của bảng kê này.',
  scope_forbidden: 'Bảng kê nằm ngoài phạm vi được cấp.',
  not_found: 'Không tìm thấy bảng kê hoặc tệp đính kèm.',
  not_cleared: 'Tệp chưa được phép tải.',
  rejected: 'Mã bảng kê hoặc tệp đính kèm không hợp lệ.',
  integrity_failed: 'Tệp không vượt qua bước kiểm tra toàn vẹn.',
  storage_unavailable: 'Kho lưu trữ chưa phản hồi. Hãy thử tải lại tệp.',
  unexpected_json: 'Máy chủ chưa trả về tệp. Hãy thử tải lại tệp.',
  unavailable: 'Chưa nhận được dữ liệu tệp đính kèm. Hãy thử lại.',
};

type State =
  | { kind: 'loading' }
  | { kind: 'replaced' }
  | { kind: 'failed'; page: number; error: EvidenceReadError }
  | { kind: 'ready'; listing: ReturnEvidenceListPage };

const evidenceFailure = (error: unknown) =>
  error instanceof EvidenceReadError ? error : new EvidenceReadError('unavailable', '');

export function StatementEvidencePage({ statementId }: { statementId: string }) {
  const { token, isHydrating, logout } = useAuth();
  return (
    <main className="mx-auto max-w-4xl space-y-5 px-4 py-8 sm:px-6">
      <header className="space-y-2">
        <a href="/search" className="text-sm font-medium underline underline-offset-4">
          Về tìm kiếm
        </a>
        <h1 className="text-2xl font-bold">Tệp đính kèm bảng kê</h1>
      </header>
      {isHydrating ? (
        <LoadingPanel label="Đang tải phiên làm việc" />
      ) : token ? (
        <EvidenceList
          key={`${token}:${statementId}`}
          statementId={statementId}
          token={token}
          logout={logout}
        />
      ) : (
        <SignInPanel />
      )}
    </main>
  );
}

function EvidenceList({
  statementId,
  token,
  logout,
}: {
  statementId: string;
  token: string;
  logout: () => void;
}) {
  const [owner] = useState(() => screenOwner(token));
  const [state, setState] = useState<State>({ kind: 'loading' });
  const [downloading, setDownloading] = useState<string | null>(null);
  const [downloadError, setDownloadError] = useState<EvidenceReadError | null>(null);
  const currentList = useRef<AbortController | null>(null);
  const currentDownload = useRef<AbortController | null>(null);
  const title = useRef<HTMLHeadingElement>(null);

  const replaced = useCallback(() => {
    currentList.current?.abort();
    currentDownload.current?.abort();
    setDownloading(null);
    setDownloadError(null);
    setState({ kind: 'replaced' });
  }, []);

  const read = useCallback(
    async (page: number, showLoading = true) => {
      const since = ownerEpoch();
      if (!owner || !stillOwns(owner, since)) return replaced();
      currentList.current?.abort();
      const request = new AbortController();
      currentList.current = request;
      if (showLoading) setState({ kind: 'loading' });
      setDownloadError(null);
      try {
        const listing = await listStatementEvidence(
          owner,
          statementId,
          { page, pageSize: PAGE_SIZE },
          request.signal
        );
        if (request.signal.aborted) return;
        if (!stillOwns(owner, since)) return replaced();
        setState({ kind: 'ready', listing });
      } catch (error) {
        if (request.signal.aborted) return;
        if (!stillOwns(owner, since)) return replaced();
        currentDownload.current?.abort();
        setDownloading(null);
        setState({ kind: 'failed', page, error: evidenceFailure(error) });
      }
    },
    [owner, replaced, statementId]
  );

  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (ownerChangeIn(event)) replaced();
    };
    window.addEventListener('storage', onStorage);
    let subscribed = true;
    queueMicrotask(() => {
      if (subscribed) void read(1);
    });
    return () => {
      subscribed = false;
      window.removeEventListener('storage', onStorage);
      currentList.current?.abort();
      currentDownload.current?.abort();
    };
  }, [read, replaced]);

  const navigate = (page: number) => {
    title.current?.focus();
    void read(page);
  };

  const download = async (item: ReturnEvidenceItem, page: number) => {
    if (!owner || currentDownload.current || item.clearance !== 'cleared') return;
    const since = ownerEpoch();
    if (!stillOwns(owner, since)) return replaced();
    const request = new AbortController();
    currentDownload.current = request;
    setDownloading(item.id);
    setDownloadError(null);
    try {
      const file = await downloadStatementEvidence(owner.token, statementId, item, request.signal);
      if (request.signal.aborted) return;
      if (!stillOwns(owner, since)) return replaced();
      saveEvidenceBlob(file.blob, file.fileName);
    } catch (error) {
      if (request.signal.aborted) return;
      if (!stillOwns(owner, since)) return replaced();
      const failure = evidenceFailure(error);
      if (['unauthenticated', 'forbidden', 'scope_forbidden', 'not_found'].includes(failure.kind)) {
        currentList.current?.abort();
        setState({ kind: 'failed', page, error: failure });
      } else {
        setDownloadError(failure);
      }
    } finally {
      if (currentDownload.current === request) currentDownload.current = null;
      if (!request.signal.aborted) setDownloading(null);
    }
  };

  const invalidateList = (kind: 'unauthenticated' | 'forbidden', correlationId: string) => {
    const page = state.kind === 'ready' ? state.listing.page : 1;
    currentList.current?.abort();
    currentDownload.current?.abort();
    setDownloading(null);
    setDownloadError(null);
    setState({ kind: 'failed', page, error: new EvidenceReadError(kind, correlationId) });
  };

  const listing = state.kind === 'ready' ? state.listing : null;
  return (
    <section aria-labelledby="statement-file-list" className="modern-card space-y-4 p-5 text-sm">
      <h2 id="statement-file-list" ref={title} tabIndex={-1} className="text-lg font-semibold">
        Danh sách tệp
      </h2>
      {state.kind === 'loading' && <LoadingPanel label="Đang tải tệp đính kèm" />}
      {state.kind === 'replaced' && (
        <p role="status">Phiên làm việc đã thay đổi. Hãy mở lại bảng kê để xem tệp.</p>
      )}
      {state.kind === 'failed' && (
        <>
          <Failure error={state.error} />
          {state.error.kind === 'unavailable' && (
            <button className="btn-secondary" type="button" onClick={() => navigate(state.page)}>
              Thử tải lại danh sách tệp
            </button>
          )}
          {state.error.kind === 'unauthenticated' && (
            <button
              className="btn-secondary"
              type="button"
              onClick={() => {
                if (stillOwns(owner, ownerEpoch())) logout();
                else replaced();
              }}
            >
              Đăng nhập lại
            </button>
          )}
        </>
      )}
      {downloadError && <Failure error={downloadError} />}
      {listing && (
        <>
          {listing.items.length === 0 ? (
            <p role="status">
              {listing.page === 1 ? 'Chưa có tệp đính kèm.' : 'Không có tệp ở trang này.'}
            </p>
          ) : (
            <ul className="divide-y divide-(--border-subtle) border-y border-(--border-subtle)">
              {listing.items.map((item) => (
                <li
                  key={item.id}
                  className="flex flex-col items-start gap-2 py-3 sm:flex-row sm:items-center"
                >
                  <div className="w-full min-w-0 space-y-1 sm:flex-1">
                    <p className="wrap-break-word font-semibold">{item.fileName}</p>
                    <p className="text-(--text-muted)">
                      {new Intl.NumberFormat('vi-VN').format(item.fileSize)} byte
                    </p>
                  </div>
                  {item.clearance === 'cleared' ? (
                    <button
                      className="btn-secondary shrink-0"
                      type="button"
                      aria-label={`Tải tệp ${item.fileName}`}
                      disabled={downloading !== null}
                      onClick={() => void download(item, listing.page)}
                    >
                      {downloading === item.id ? 'Đang tải…' : 'Tải tệp'}
                    </button>
                  ) : (
                    <span className="shrink-0 text-(--text-muted)">Chưa được phép tải</span>
                  )}
                </li>
              ))}
            </ul>
          )}
          {(listing.page > 1 || listing.total > PAGE_SIZE) && (
            <nav aria-label="Phân trang tệp đính kèm" className="flex flex-wrap items-center gap-2">
              <button
                className="btn-secondary"
                type="button"
                disabled={listing.page === 1 || downloading !== null}
                onClick={() => navigate(listing.page - 1)}
              >
                Trang trước
              </button>
              <span>Trang {listing.page}</span>
              <button
                className="btn-secondary"
                type="button"
                disabled={listing.page * PAGE_SIZE >= listing.total || downloading !== null}
                onClick={() => navigate(listing.page + 1)}
              >
                Trang sau
              </button>
            </nav>
          )}
        </>
      )}
      {listing && owner && (
        <ScopedEvidenceUpload
          owner={owner}
          entityType="STATEMENT"
          entityId={statementId}
          allowed
          onSessionInvalid={(correlationId) => invalidateList('unauthenticated', correlationId)}
          onScopeForbidden={(correlationId) => invalidateList('forbidden', correlationId)}
          onUploaded={() => void read(1, false)}
        />
      )}
    </section>
  );
}

function Failure({ error }: { error: EvidenceReadError }) {
  return (
    <div
      role="alert"
      className="rounded-lg border border-(--status-risk-border) bg-(--status-risk-bg) p-3"
    >
      <p className="text-(--status-risk-text)">{messages[error.kind]}</p>
      <CorrelationId value={error.correlationId} />
    </div>
  );
}
