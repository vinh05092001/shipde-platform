'use client';

import Link from 'next/link';
import { LockKeyhole, Paperclip } from 'lucide-react';
import { Card, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/EmptyState';
import { SectionCard } from '@/components/ui/SectionCard';
import { StatementFileTable } from '../statement-evidence/StatementFileTable';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { CorrelationId, LoadingPanel } from '@/components/notifications/StatePanels';
import {
  ownerChangeIn,
  ownerEpoch,
  screenOwner,
  stillOwns,
} from '../claim-policies/session-request';
import {
  downloadScopedEvidence,
  EvidenceReadError,
  listScopedEvidence,
  type ReturnEvidenceItem,
  type BrowsableEvidenceType,
  type ReturnEvidenceListPage,
  saveEvidenceBlob,
} from './evidence-read-api';

import { ScopedEvidenceUpload } from './ScopedEvidenceUpload';
import type { EvidenceError } from './evidence-api';

const PAGE_SIZE = 10;
const scopeCopy = {
  STATEMENT: { heading: 'Danh sách tệp', subject: 'bảng kê', scope: 'Bảng kê' },
  DISCREPANCY: { heading: 'Tệp đính kèm của phát hiện', subject: 'phát hiện', scope: 'Phát hiện' },
};
const messages = (subject: string, scope: string) => ({
  unauthenticated: 'Phiên đăng nhập đã hết hạn.',
  forbidden: `Bạn không có quyền xem tệp đính kèm của ${subject} này.`,
  scope_forbidden: `${scope} nằm ngoài phạm vi được cấp.`,
  not_found: `Không tìm thấy ${subject} hoặc tệp đính kèm.`,
  not_cleared: 'Tệp chưa được phép tải.',
  rejected: `Mã ${subject} hoặc tệp đính kèm không hợp lệ.`,
  integrity_failed: 'Tệp không vượt qua bước kiểm tra toàn vẹn.',
  storage_unavailable: 'Kho lưu trữ chưa phản hồi. Hãy thử tải lại tệp.',
  unexpected_json: 'Máy chủ chưa trả về tệp. Hãy thử tải lại tệp.',
  unavailable: 'Chưa nhận được dữ liệu tệp đính kèm. Hãy thử lại.',
});

type State =
  | { kind: 'loading' }
  | { kind: 'replaced' }
  | { kind: 'failed'; page: number; error: EvidenceReadError }
  | { kind: 'ready'; listing: ReturnEvidenceListPage; uploadError?: EvidenceError };

const evidenceFailure = (error: unknown) =>
  error instanceof EvidenceReadError ? error : new EvidenceReadError('unavailable', '');

export function ScopedEvidenceList({
  entityId,
  entityType,
  token,
  logout,
}: {
  entityId: string;
  entityType: BrowsableEvidenceType;
  token: string;
  logout: () => void;
}) {
  const headingId = useId();
  const inputId = useId();
  const copy = scopeCopy[entityType];
  const failureCopy = messages(copy.subject, copy.scope);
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
    async (page: number, options: { background?: boolean; uploadError?: EvidenceError } = {}) => {
      const since = ownerEpoch();
      if (!owner || !stillOwns(owner, since)) return replaced();
      currentList.current?.abort();
      const request = new AbortController();
      currentList.current = request;
      if (!options.background) {
        currentDownload.current?.abort();
        currentDownload.current = null;
        setDownloading(null);
        setState({ kind: 'loading' });
      }
      setDownloadError(null);
      try {
        const listing = await listScopedEvidence(
          owner,
          entityType,
          entityId,
          { page, pageSize: PAGE_SIZE },
          request.signal
        );
        if (request.signal.aborted) return;
        if (!stillOwns(owner, since)) return replaced();
        setState({ kind: 'ready', listing, uploadError: options.uploadError });
      } catch (error) {
        if (request.signal.aborted) return;
        if (!stillOwns(owner, since)) return replaced();
        currentDownload.current?.abort();
        setDownloading(null);
        setState({ kind: 'failed', page, error: evidenceFailure(error) });
      }
    },
    [owner, replaced, entityType, entityId]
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
      const file = await downloadScopedEvidence(
        owner.token,
        entityType,
        entityId,
        item,
        request.signal
      );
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
  const upload = state.kind === 'ready' && owner && (
    <ScopedEvidenceUpload
      inputId={inputId}
      owner={owner}
      entityType={entityType}
      entityId={entityId}
      allowed
      onSessionInvalid={(correlationId) => invalidateList('unauthenticated', correlationId)}
      onScopeForbidden={(correlationId) => invalidateList('forbidden', correlationId)}
      onAmbiguousRejection={
        entityType === 'STATEMENT' ? (uploadError) => void read(1, { uploadError }) : undefined
      }
      initialError={state.uploadError}
      onUploaded={() => void read(1, { background: true })}
    />
  );
  const pagination = listing && (listing.page > 1 || listing.total > PAGE_SIZE) && (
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
  );
  const downloadButton = (item: ReturnEvidenceItem, page: number) => (
    <button
      className="btn-secondary shrink-0"
      type="button"
      aria-label={`Tải tệp ${item.fileName}`}
      disabled={downloading !== null}
      onClick={() => void download(item, page)}
    >
      {downloading === item.id ? 'Đang tải…' : 'Tải tệp'}
    </button>
  );
  const failureAction =
    state.kind === 'failed' &&
    (state.error.kind === 'unavailable' ? (
      <button className="btn-secondary" type="button" onClick={() => navigate(state.page)}>
        Thử tải lại danh sách tệp
      </button>
    ) : state.error.kind === 'unauthenticated' ? (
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
    ) : null);

  if (entityType === 'STATEMENT') {
    const error = state.kind === 'failed' ? state.error : downloadError;
    const denied = error?.kind === 'forbidden' || error?.kind === 'scope_forbidden';
    const findStatement = (
      <Link href="/search" className="btn-secondary">
        Tìm lại bảng kê
      </Link>
    );
    return (
      <>
        <Card asChild>
          <section aria-labelledby={headingId}>
            <CardHeader>
              <div>
                <CardTitle id={headingId} ref={title} tabIndex={-1}>
                  {copy.heading}
                </CardTitle>
                {listing && (
                  <CardDescription>
                    {listing.total.toLocaleString('vi-VN')} tệp đính kèm trong bảng kê.
                  </CardDescription>
                )}
              </div>
            </CardHeader>
            {state.kind === 'loading' && (
              <p role="status" className="p-4 text-sm">
                Đang tải tệp đính kèm…
              </p>
            )}
            {state.kind === 'replaced' && (
              <EmptyState
                variant="plain"
                icon={LockKeyhole}
                title="Phiên làm việc đã thay đổi"
                description="Mở lại bảng kê từ kết quả tìm kiếm để xem tệp trong phiên hiện tại."
                action={findStatement}
              />
            )}
            {error && (
              <EmptyState
                variant="plain"
                kind="error"
                icon={denied ? LockKeyhole : undefined}
                title={
                  denied
                    ? 'Quyền truy cập bị giới hạn'
                    : downloadError
                      ? 'Chưa tải được tệp'
                      : 'Chưa xem được danh sách tệp'
                }
                description={failureCopy[error.kind]}
                details={error.correlationId && <CorrelationId value={error.correlationId} />}
                action={failureAction || (!downloadError && findStatement)}
              />
            )}
            {listing &&
              (listing.items.length ? (
                <StatementFileTable
                  items={listing.items}
                  downloadButton={(item) => downloadButton(item, listing.page)}
                />
              ) : (
                <EmptyState
                  variant="plain"
                  icon={Paperclip}
                  title={listing.page === 1 ? 'Chưa có tệp đính kèm.' : 'Không có tệp ở trang này.'}
                  description={
                    listing.page === 1
                      ? 'Chọn chứng từ để đính kèm vào bảng kê này.'
                      : 'Quay về trang trước để xem các tệp đã lưu.'
                  }
                  action={
                    listing.page === 1 && upload ? (
                      <a href={`#${inputId}`} className="btn-secondary">
                        Chọn tệp đính kèm
                      </a>
                    ) : undefined
                  }
                />
              ))}
            {pagination && (
              <div className="border-t border-(--border-subtle) px-4 py-3">{pagination}</div>
            )}
          </section>
        </Card>
        {upload && (
          <SectionCard
            title="Thêm tệp đính kèm"
            description="Chọn bảng tính hoặc ảnh chứng từ để lưu cùng bảng kê."
          >
            {upload}
          </SectionCard>
        )}
      </>
    );
  }

  return (
    <section aria-labelledby={headingId} className="modern-card space-y-4 p-5 text-sm">
      <h2 id={headingId} ref={title} tabIndex={-1} className="text-lg font-semibold">
        {copy.heading}
      </h2>
      {state.kind === 'loading' && <LoadingPanel label="Đang tải tệp đính kèm" />}
      {state.kind === 'replaced' && (
        <p role="status">Phiên làm việc đã thay đổi. Hãy mở lại {copy.subject} để xem tệp.</p>
      )}
      {state.kind === 'failed' && (
        <>
          <Failure error={state.error} message={failureCopy[state.error.kind]} />
          {failureAction}
        </>
      )}
      {downloadError && <Failure error={downloadError} message={failureCopy[downloadError.kind]} />}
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
                    downloadButton(item, listing.page)
                  ) : (
                    <span className="shrink-0 text-(--text-muted)">Chưa được phép tải</span>
                  )}
                </li>
              ))}
            </ul>
          )}
          {pagination}
        </>
      )}
      {upload}
    </section>
  );
}

function Failure({ error, message }: { error: EvidenceReadError; message: string }) {
  return (
    <div
      role="alert"
      className="rounded-lg border border-(--status-risk-border) bg-(--status-risk-bg) p-3"
    >
      <p className="text-(--status-risk-text)">{message}</p>
      <CorrelationId value={error.correlationId} />
    </div>
  );
}
