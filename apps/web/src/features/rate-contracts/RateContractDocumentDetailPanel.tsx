'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  FilePenLine,
  FileQuestion,
  FileText,
  RefreshCw,
  ShieldAlert,
} from 'lucide-react';
import { CorrelationId, LoadingPanel } from '@/components/notifications/StatePanels';
import { EmptyState } from '@/components/ui/EmptyState';
import { SectionCard } from '@/components/ui/SectionCard';
import { StatusBadge } from '@/components/ui/StatusBadge';
import { formatDate, formatTimestamp } from '@/features/claim-policies/labels';
import { isUuid } from '@/features/cod-ledger/cod-ledger-api';
import { type SessionInvalid, SessionScreen } from '@/features/cod-ledger/SessionScreen';
import { beginLedgerSession, isCurrentSession } from '@/features/cod-ledger/session-end';
import {
  fetchRateContractDocumentById,
  formatBytes,
  type RateContractDocument,
  RateContractError,
} from './rate-contracts-api';

const FORBIDDEN_LINKS = [
  { href: '/reconciliation/rates/documents', label: 'Về danh sách hợp đồng cước' },
  { href: '/dashboard', label: 'Về trang tổng quan' },
];

type DetailState =
  | { kind: 'invalid-id' }
  | { kind: 'loading' }
  | { kind: 'forbidden'; correlationId: string | null }
  | { kind: 'not-found'; correlationId: string | null }
  | { kind: 'error'; message: string; correlationId: string | null }
  | { kind: 'ready'; document: RateContractDocument; correlationId: string | null };

function RateContractDocumentDetailContent({
  token,
  documentId,
  onSessionInvalid,
}: {
  token: string;
  documentId: string;
  onSessionInvalid: SessionInvalid;
}) {
  const validId = isUuid(documentId);
  const [view, setView] = useState<DetailState>(() =>
    validId ? { kind: 'loading' } : { kind: 'invalid-id' }
  );
  const [reloadTick, setReloadTick] = useState(0);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!validId) return;
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    const session = beginLedgerSession(token);

    fetchRateContractDocumentById(token, documentId, ctrl.signal).then(
      (res) => {
        if (!isCurrentSession(session)) return;
        setView({ kind: 'ready', document: res.document, correlationId: res.correlationId });
      },
      (err: unknown) => {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        if (!isCurrentSession(session)) return;
        if (err instanceof RateContractError) {
          if (err.kind === 'session' || err.kind === 'stale-session') {
            onSessionInvalid(session, err.correlationId);
            return;
          }
          if (err.kind === 'forbidden') {
            setView({ kind: 'forbidden', correlationId: err.correlationId });
            return;
          }
          if (err.kind === 'not-found') {
            setView({ kind: 'not-found', correlationId: err.correlationId });
            return;
          }
          setView({ kind: 'error', message: err.message, correlationId: err.correlationId });
          return;
        }
        setView({
          kind: 'error',
          message: 'Kho lưu trữ hoặc máy chủ tạm thời bận. Vui lòng thử lại.',
          correlationId: null,
        });
      }
    );

    return () => ctrl.abort();
  }, [documentId, onSessionInvalid, reloadTick, token, validId]);

  const handleReload = useCallback(() => {
    if (!validId) return;
    setView({ kind: 'loading' });
    setReloadTick((n) => n + 1);
  }, [validId]);

  return (
    <div className="grid min-w-0 gap-4">
      <nav
        aria-label="Thao tác tài liệu hợp đồng"
        className="flex min-w-0 flex-wrap items-center gap-2"
      >
        <Link href="/reconciliation/rates/documents" className="btn-secondary">
          <ArrowLeft size={16} aria-hidden="true" /> Danh sách tài liệu hợp đồng cước
        </Link>
        {validId && (
          <button
            type="button"
            onClick={handleReload}
            disabled={view.kind === 'loading'}
            className="btn-secondary"
          >
            <RefreshCw size={16} aria-hidden="true" /> Tải lại
          </button>
        )}
        <Link href="/reconciliation/rates/versions/new" className="btn-primary sm:ms-auto">
          <FilePenLine size={16} aria-hidden="true" /> Soạn phiên bản biểu giá từ hợp đồng
        </Link>
      </nav>

      {view.kind === 'invalid-id' && (
        <div role="alert" data-testid="rate-contract-invalid-id">
          <EmptyState
            icon={FileQuestion}
            title="Mã tài liệu hợp đồng không hợp lệ"
            description="Hãy mở lại tài liệu từ danh sách hợp đồng cước."
          />
        </div>
      )}

      {view.kind === 'loading' && (
        <LoadingPanel label="Đang tải chi tiết tài liệu hợp đồng cước..." />
      )}

      {view.kind === 'forbidden' && (
        <div role="alert" data-testid="state-forbidden">
          <EmptyState
            kind="forbidden"
            title="Bạn chưa có quyền xem tài liệu này"
            description="Bạn không có quyền xem tài liệu hợp đồng cước vận chuyển."
            action={
              <div className="flex flex-wrap justify-center gap-2">
                {FORBIDDEN_LINKS.map((link) => (
                  <Link key={link.href} href={link.href} className="btn-secondary">
                    {link.label}
                  </Link>
                ))}
              </div>
            }
          >
            <CorrelationId disclosure value={view.correlationId} />
          </EmptyState>
        </div>
      )}

      {view.kind === 'not-found' && (
        <div role="alert" data-testid="rate-contract-not-found">
          <EmptyState
            icon={FileQuestion}
            title="Không tìm thấy tài liệu hợp đồng"
            description="Tài liệu không tồn tại, không thuộc cửa hàng hiện tại hoặc nằm ngoài phạm vi tài khoản hãng vận chuyển bạn được cấp quyền."
          >
            <CorrelationId disclosure value={view.correlationId} />
          </EmptyState>
        </div>
      )}

      {view.kind === 'error' && (
        <EmptyState
          kind="error"
          testId="state-error"
          title="Không tải được chi tiết tài liệu hợp đồng"
          description={view.message}
          action={
            <button type="button" className="btn-secondary" onClick={handleReload}>
              <RefreshCw size={16} aria-hidden="true" /> Thử lại
            </button>
          }
        >
          <CorrelationId disclosure value={view.correlationId} />
        </EmptyState>
      )}

      {view.kind === 'ready' && (
        <div className="grid min-w-0 gap-4">
          <SectionCard
            title={view.document.title}
            icon={FileText}
            testId="rate-contract-detail-card"
            className="wrap-anywhere"
            actions={<StatusBadge tone="warn" label="Bản nháp" />}
          >
            <dl className="grid min-w-0 gap-4 sm:grid-cols-3">
              <div className="min-w-0">
                <dt className="text-meta text-(--text-secondary)">Phiên bản</dt>
                <dd
                  className="mt-1 truncate font-semibold tabular-nums"
                  title={view.document.version}
                >
                  {view.document.version}
                </dd>
              </div>
              <div className="min-w-0">
                <dt className="text-meta text-(--text-secondary)">Hiệu lực hợp đồng (bao gồm)</dt>
                <dd className="mt-1 font-semibold tabular-nums">
                  {formatDate(view.document.effective_from)} –{' '}
                  {view.document.effective_to
                    ? formatDate(view.document.effective_to)
                    : 'Không giới hạn'}
                </dd>
              </div>
              <div className="min-w-0">
                <dt className="text-meta text-(--text-secondary)">Thời điểm tải lên</dt>
                <dd className="mt-1 font-semibold tabular-nums">
                  {formatTimestamp(view.document.created_at)}
                </dd>
              </div>
            </dl>
            <details className="mt-4 border-t border-(--border-subtle) pt-3 text-meta text-(--text-secondary)">
              <summary className="cursor-pointer font-medium">Chi tiết kỹ thuật</summary>
              <dl className="mt-2 grid min-w-0 gap-2 sm:grid-cols-3">
                <div className="min-w-0">
                  <dt>Mã tài liệu</dt>
                  <dd className="break-all font-mono">{view.document.id}</dd>
                </div>
                <div className="min-w-0">
                  <dt>Mã tài khoản hãng vận chuyển</dt>
                  <dd className="break-all font-mono">{view.document.carrier_account_id}</dd>
                </div>
                <div className="min-w-0">
                  <dt>Mã người tải lên</dt>
                  <dd className="break-all font-mono">{view.document.uploaded_by}</dd>
                </div>
              </dl>
              <div className="mt-2">
                <CorrelationId value={view.correlationId} />
              </div>
            </details>
          </SectionCard>

          <SectionCard
            title="Tệp hợp đồng gốc"
            icon={FileText}
            actions={
              <StatusBadge
                tone="info"
                label="Đã qua kiểm tra sơ bộ"
                testId="rate-contract-scan-status"
              />
            }
          >
            <dl className="grid min-w-0 gap-4 sm:grid-cols-2">
              <div className="min-w-0">
                <dt className="text-meta text-(--text-secondary)">Tên tệp</dt>
                <dd className="mt-1 truncate font-medium" title={view.document.file.file_name}>
                  {view.document.file.file_name}
                </dd>
              </div>
              <div>
                <dt className="text-meta text-(--text-secondary)">Định dạng và dung lượng</dt>
                <dd className="mt-1 font-medium tabular-nums">
                  PDF · {formatBytes(view.document.file.size_bytes)}
                </dd>
              </div>
              <div className="min-w-0 sm:col-span-2">
                <dt className="text-meta text-(--text-secondary)">
                  Mã kiểm tra toàn vẹn (SHA-256)
                </dt>
                <dd
                  data-testid="rate-contract-checksum"
                  className="mt-1 break-all font-mono text-sm text-(--text-primary)"
                >
                  {view.document.file.checksum_sha256}
                </dd>
              </div>
            </dl>
            <div className="mt-4 flex items-start gap-2 rounded-lg border border-(--status-warn-border) bg-(--status-warn-bg) p-3 text-sm text-(--status-warn-text)">
              <ShieldAlert size={16} aria-hidden="true" className="mt-0.5 shrink-0" />
              <p>
                Tệp gốc được lưu riêng tư và chưa thể tải xuống. Chỉ có thể tải sau khi tệp vượt qua
                bước quét mã độc đáng tin cậy.
              </p>
            </div>
          </SectionCard>
        </div>
      )}
    </div>
  );
}

export function RateContractDocumentDetailPanel({ documentId }: { documentId: string }) {
  return (
    <SessionScreen
      title="Chi tiết tài liệu hợp đồng cước"
      intro="Xem thời hạn hiệu lực, thông tin tệp PDF gốc và trạng thái kiểm tra của hợp đồng."
      headerIcon={FileText}
      discloseReference
    >
      {(token, onSessionInvalid) => (
        <RateContractDocumentDetailContent
          token={token}
          documentId={documentId}
          onSessionInvalid={onSessionInvalid}
        />
      )}
    </SessionScreen>
  );
}
