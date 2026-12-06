'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  CorrelationId,
  ErrorPanel,
  ForbiddenPanel,
  LoadingPanel,
} from '@/components/notifications/StatePanels';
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
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-4 text-sm">
          <Link
            href="/reconciliation/rates/documents"
            className="font-medium text-sky-700 underline hover:text-sky-900"
          >
            ← Danh sách tài liệu hợp đồng cước
          </Link>
          <Link
            href="/reconciliation/rates/versions/new"
            className="font-medium text-sky-700 underline hover:text-sky-900"
          >
            Soạn phiên bản biểu giá từ hợp đồng →
          </Link>
        </div>
        {validId ? (
          <button
            type="button"
            onClick={handleReload}
            disabled={view.kind === 'loading'}
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50"
          >
            Tải lại
          </button>
        ) : null}
      </div>

      {view.kind === 'invalid-id' ? (
        <section
          role="alert"
          data-testid="rate-contract-invalid-id"
          className="rounded-xl border border-amber-200 bg-amber-50 p-5 text-sm text-amber-950"
        >
          <h2 className="font-semibold">Mã tài liệu hợp đồng không hợp lệ</h2>
          <p className="mt-1">Mã tài liệu phải là UUID gồm 36 ký tự hợp lệ.</p>
        </section>
      ) : null}

      {view.kind === 'loading' ? (
        <LoadingPanel label="Đang tải chi tiết tài liệu hợp đồng cước..." />
      ) : null}

      {view.kind === 'forbidden' ? (
        <ForbiddenPanel
          message="Bạn không có quyền xem tài liệu hợp đồng cước vận chuyển."
          correlationId={view.correlationId}
          links={FORBIDDEN_LINKS}
        />
      ) : null}

      {view.kind === 'not-found' ? (
        <section
          role="alert"
          data-testid="rate-contract-not-found"
          className="space-y-2 rounded-xl border border-amber-200 bg-amber-50 p-5 text-sm text-amber-950"
        >
          <h2 className="text-base font-semibold">Không tìm thấy tài liệu hợp đồng</h2>
          <p>
            Tài liệu không tồn tại, không thuộc cửa hàng hiện tại hoặc nằm ngoài phạm vi tài khoản
            hãng vận chuyển bạn được cấp quyền.
          </p>
          <CorrelationId value={view.correlationId} />
        </section>
      ) : null}

      {view.kind === 'error' ? (
        <ErrorPanel
          title="Không tải được chi tiết tài liệu hợp đồng"
          error={{ message: view.message, correlationId: view.correlationId }}
          onRetry={handleReload}
        />
      ) : null}

      {view.kind === 'ready' ? (
        <section
          aria-labelledby="rate-contract-detail-heading"
          data-testid="rate-contract-detail-card"
          className="space-y-5 rounded-xl border border-slate-200 bg-white p-5 shadow-xs"
        >
          <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-200 pb-4">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2
                  id="rate-contract-detail-heading"
                  className="text-lg font-semibold text-slate-900"
                >
                  {view.document.title}
                </h2>
                <span className="badge-warn rounded px-2 py-0.5 text-xs">
                  Bản nháp ({view.document.status})
                </span>
              </div>
              <p className="mt-1 font-mono text-xs text-slate-600">
                Phiên bản: {view.document.version} · ID: {view.document.id}
              </p>
            </div>
            <CorrelationId value={view.correlationId} />
          </div>

          <dl className="grid gap-4 sm:grid-cols-3">
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-4">
              <dt className="text-xs font-medium text-slate-500">Tài khoản hãng vận chuyển</dt>
              <dd className="mt-1 break-all font-mono text-xs font-semibold text-slate-900">
                {view.document.carrier_account_id}
              </dd>
            </div>

            <div className="rounded-lg border border-slate-200 bg-slate-50 p-4">
              <dt className="text-xs font-medium text-slate-500">Hiệu lực hợp đồng (bao gồm)</dt>
              <dd className="mt-1 font-mono text-sm font-semibold text-slate-900">
                {formatDate(view.document.effective_from)} –{' '}
                {view.document.effective_to
                  ? formatDate(view.document.effective_to)
                  : 'Không giới hạn'}
              </dd>
            </div>

            <div className="rounded-lg border border-slate-200 bg-slate-50 p-4">
              <dt className="text-xs font-medium text-slate-500">Người tải lên & thời điểm</dt>
              <dd className="mt-1 break-all font-mono text-xs text-slate-900">
                {view.document.uploaded_by}
              </dd>
              <dd className="text-xs text-slate-600">
                {formatTimestamp(view.document.created_at)}
              </dd>
            </div>
          </dl>

          <div className="space-y-3 rounded-lg border border-slate-200 bg-slate-50 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-slate-900">Thông tin tệp PDF gốc</h3>
              <span
                data-testid="rate-contract-scan-status"
                className="badge-ok rounded px-2 py-0.5 text-xs"
              >
                {view.document.file.scan_status}
              </span>
            </div>
            <dl className="grid gap-3 text-xs sm:grid-cols-2">
              <div>
                <dt className="font-medium text-slate-500">Tên tệp</dt>
                <dd className="mt-0.5 break-all font-mono text-slate-900">
                  {view.document.file.file_name}
                </dd>
              </div>
              <div>
                <dt className="font-medium text-slate-500">Định dạng & dung lượng</dt>
                <dd className="mt-0.5 font-mono text-slate-900">
                  {view.document.file.mime_type} · {formatBytes(view.document.file.size_bytes)}
                </dd>
              </div>
              <div className="sm:col-span-2">
                <dt className="font-medium text-slate-500">Mã kiểm tra toàn vẹn (SHA-256)</dt>
                <dd
                  data-testid="rate-contract-checksum"
                  className="mt-0.5 break-all font-mono text-slate-900"
                >
                  {view.document.file.checksum_sha256}
                </dd>
              </div>
            </dl>
            <p className="text-xs text-slate-600">
              Tệp gốc được lưu riêng tư trong kho đối tượng của cửa hàng (không lộ đường dẫn lưu
              trữ). Tải xuống trực tiếp chỉ mở sau khi hoàn tất quét chống mã độc tin cậy (D5).
            </p>
          </div>
        </section>
      ) : null}
    </div>
  );
}

export function RateContractDocumentDetailPanel({ documentId }: { documentId: string }) {
  return (
    <SessionScreen
      title="Chi tiết tài liệu hợp đồng cước"
      intro="Xem siêu dữ liệu, mã kiểm tra toàn vẹn SHA-256 và trạng thái kiểm duyệt tệp PDF hợp đồng gốc dùng để trích dẫn biểu giá (SCR-RATE-01)."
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
