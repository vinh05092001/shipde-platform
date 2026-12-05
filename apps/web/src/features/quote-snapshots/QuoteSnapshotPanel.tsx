'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  CorrelationId,
  ErrorPanel,
  ForbiddenPanel,
  LoadingPanel,
} from '@/components/notifications/StatePanels';
import { isUuid } from '@/features/cod-ledger/cod-ledger-api';
import { CARRIER_LABEL, formatTimestamp } from '@/features/cod-ledger/labels';
import { type SessionInvalid, SessionScreen } from '@/features/cod-ledger/SessionScreen';
import { beginLedgerSession, isCurrentSession } from '@/features/cod-ledger/session-end';
import { formatVnd } from '@/features/finding-cases/case-labels';
import {
  type DecodedQuoteSnapshot,
  fetchQuoteSnapshot,
  QuoteSnapshotError,
} from './quote-snapshots-api';

const FORBIDDEN_LINKS = [
  { href: '/shipping-options/compare', label: 'So sánh báo giá trực tiếp' },
  { href: '/dashboard', label: 'Về trang tổng quan' },
];

type ViewState =
  | { kind: 'loading' }
  | { kind: 'forbidden'; correlationId: string | null }
  | { kind: 'error'; message: string; correlationId: string | null }
  | { kind: 'ready'; snapshot: DecodedQuoteSnapshot; correlationId: string };

function QuoteSnapshotContent({
  snapshotId,
  token,
  onSessionInvalid,
}: {
  snapshotId: string;
  token: string;
  onSessionInvalid: SessionInvalid;
}) {
  const validId = isUuid(snapshotId);
  const [view, setView] = useState<ViewState>(() =>
    validId
      ? { kind: 'loading' }
      : {
          kind: 'error',
          message: 'Không tìm thấy ảnh chụp báo giá này trong phạm vi đơn hàng được phép.',
          correlationId: null,
        }
  );
  const [reloadTick, setReloadTick] = useState(0);
  const abortRef = useRef<AbortController | null>(null);

  const handleRetry = useCallback(() => {
    setView({ kind: 'loading' });
    setReloadTick((n) => n + 1);
  }, []);

  useEffect(() => {
    if (!validId) return;
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    const session = beginLedgerSession(token);
    const tick = reloadTick;

    fetchQuoteSnapshot(snapshotId, ctrl.signal)
      .then((res) => {
        if (tick !== reloadTick || !isCurrentSession(session)) return;
        setView({
          kind: 'ready',
          snapshot: res.snapshot,
          correlationId: res.correlationId,
        });
      })
      .catch((err: unknown) => {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        if (!isCurrentSession(session)) return;
        if (err instanceof QuoteSnapshotError) {
          if (err.kind === 'session' || err.kind === 'stale-session') {
            onSessionInvalid(session, err.correlationId);
            return;
          }
          if (err.kind === 'forbidden') {
            setView({ kind: 'forbidden', correlationId: err.correlationId });
            return;
          }
          setView({
            kind: 'error',
            message: err.message,
            correlationId: err.correlationId,
          });
          return;
        }
        setView({
          kind: 'error',
          message: 'Hệ thống bằng chứng báo giá tạm thời không phản hồi. Vui lòng thử lại sau.',
          correlationId: null,
        });
      });

    return () => {
      ctrl.abort();
    };
  }, [onSessionInvalid, reloadTick, snapshotId, token, validId]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link
          href="/shipping-options/compare"
          className="text-sm font-medium text-sky-700 underline hover:text-sky-900"
        >
          ← Về trang so sánh báo giá
        </Link>
        {validId ? (
          <button
            type="button"
            onClick={handleRetry}
            disabled={view.kind === 'loading'}
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50"
          >
            Xác minh lại toàn vẹn
          </button>
        ) : null}
      </div>

      {view.kind === 'loading' ? (
        <LoadingPanel label="Đang tải ảnh chụp báo giá bất biến và xác minh băm SHA-256..." />
      ) : null}

      {view.kind === 'forbidden' ? (
        <ForbiddenPanel
          message="Vai trò của bạn chưa được cấp quyền xem đơn hàng và bằng chứng báo giá."
          correlationId={view.correlationId}
          links={FORBIDDEN_LINKS}
        />
      ) : null}

      {view.kind === 'error' ? (
        <ErrorPanel
          title="Không thể tải ảnh chụp báo giá"
          error={{ message: view.message, correlationId: view.correlationId }}
          onRetry={handleRetry}
        />
      ) : null}

      {view.kind === 'ready' ? (
        <>
          {view.snapshot.integrity === 'VERIFIED' ? (
            <div
              role="status"
              className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900"
            >
              Toàn vẹn bằng chứng đã xác minh (VERIFIED — BR-QTE-01): cả dữ liệu yêu cầu và phản hồi
              hãng đều khớp mã băm SHA-256 ghi nhận ban đầu.
            </div>
          ) : (
            <div
              role="alert"
              className="rounded-lg border border-rose-300 bg-rose-50 px-4 py-3 text-sm font-medium text-rose-900"
            >
              Cảnh báo sai lệch toàn vẹn (MISMATCH): dữ liệu lưu trữ không khớp mã băm SHA-256 ban
              đầu. Không dùng bản ghi này làm căn cứ tranh chấp cước phí.
            </div>
          )}

          <section
            aria-labelledby="quote-snapshot-summary-heading"
            className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 shadow-xs"
          >
            <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-200 pb-4">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h2
                    id="quote-snapshot-summary-heading"
                    className="text-lg font-semibold text-slate-900"
                  >
                    {CARRIER_LABEL[view.snapshot.carrier_code]} · {view.snapshot.service_code}
                  </h2>
                  <span
                    className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium ${
                      view.snapshot.integrity === 'VERIFIED'
                        ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                        : 'border-rose-200 bg-rose-50 text-rose-800'
                    }`}
                  >
                    {view.snapshot.integrity}
                  </span>
                </div>
                <p className="mt-1 text-xs text-slate-600">
                  Snapshot ID: <span className="font-mono text-slate-800">{view.snapshot.id}</span>{' '}
                  · Đơn hàng:{' '}
                  <span className="font-mono text-slate-800">{view.snapshot.order_id}</span>
                </p>
              </div>
              <CorrelationId value={view.correlationId} />
            </div>

            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-4">
                <p className="text-xs font-medium text-slate-600">Tổng phí phải trả</p>
                <p className="mt-1 text-xl font-semibold text-slate-900">
                  {formatVnd(view.snapshot.total_payable_vnd)}
                </p>
              </div>

              <div className="rounded-lg border border-slate-200 bg-slate-50 p-4">
                <p className="text-xs font-medium text-slate-600">Thời hạn hiệu lực báo giá</p>
                <p className="mt-1 text-sm font-semibold text-slate-900">
                  {formatTimestamp(view.snapshot.expires_at)}
                </p>
                <p className="mt-1 text-xs text-slate-600">
                  Nguồn: <span className="font-mono">{view.snapshot.expiry_source}</span>
                </p>
              </div>

              <div className="rounded-lg border border-slate-200 bg-slate-50 p-4">
                <p className="text-xs font-medium text-slate-600">Adapter & Danh mục phí</p>
                <p className="mt-1 font-mono text-sm font-semibold text-slate-900">
                  {view.snapshot.adapter_version}
                </p>
                <p className="mt-1 text-xs text-slate-600">
                  Catalog rev:{' '}
                  <span className="font-mono">{view.snapshot.fee_catalog_revision}</span>
                </p>
              </div>

              <div className="rounded-lg border border-slate-200 bg-slate-50 p-4">
                <p className="text-xs font-medium text-slate-600">Thời điểm ghi nhận</p>
                <p className="mt-1 text-sm font-semibold text-slate-900">
                  {formatTimestamp(view.snapshot.captured_at)}
                </p>
                <p className="mt-1 text-xs text-slate-600">
                  Nhận từ HVC: {formatTimestamp(view.snapshot.received_at)}
                </p>
              </div>
            </div>
          </section>

          <section
            aria-labelledby="quote-snapshot-exchange-heading"
            className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 shadow-xs"
          >
            <h2
              id="quote-snapshot-exchange-heading"
              className="text-base font-semibold text-slate-900"
            >
              Mã băm SHA-256 & nội dung trao đổi hãng vận chuyển
            </h2>

            {view.snapshot.request.body === null || view.snapshot.response.body === null ? (
              <div
                role="note"
                className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900"
              >
                Nội dung yêu cầu/phản hồi thô có chứa địa chỉ hoặc số điện thoại nên đã được ẩn vì
                tài khoản chưa có quyền <span className="font-mono">pii:unmask</span> (D15). Mã băm
                SHA-256 và trạng thái toàn vẹn vẫn hiển thị đầy đủ.
              </div>
            ) : null}

            <div className="grid gap-4 lg:grid-cols-2">
              <div className="rounded-lg border border-slate-200 p-4">
                <h3 className="text-sm font-semibold text-slate-900">Yêu cầu gửi hãng (Request)</h3>
                <p className="mt-1 break-all font-mono text-xs text-slate-700">
                  SHA-256: {view.snapshot.request.sha256}
                </p>
                {view.snapshot.request.body !== null ? (
                  <pre className="mt-3 max-h-60 overflow-auto rounded-md bg-slate-50 p-3 font-mono text-xs text-slate-800">
                    {view.snapshot.request.body}
                  </pre>
                ) : (
                  <p className="mt-3 text-xs italic text-slate-500">
                    Đã ẩn nội dung (cần pii:unmask)
                  </p>
                )}
              </div>

              <div className="rounded-lg border border-slate-200 p-4">
                <h3 className="text-sm font-semibold text-slate-900">
                  Phản hồi từ hãng (Response)
                </h3>
                <p className="mt-1 break-all font-mono text-xs text-slate-700">
                  SHA-256: {view.snapshot.response.sha256}
                </p>
                {view.snapshot.response.body !== null ? (
                  <pre className="mt-3 max-h-60 overflow-auto rounded-md bg-slate-50 p-3 font-mono text-xs text-slate-800">
                    {view.snapshot.response.body}
                  </pre>
                ) : (
                  <p className="mt-3 text-xs italic text-slate-500">
                    Đã ẩn nội dung (cần pii:unmask)
                  </p>
                )}
              </div>
            </div>
          </section>

          <section
            aria-labelledby="quote-snapshot-normalized-heading"
            className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs"
          >
            <h2
              id="quote-snapshot-normalized-heading"
              className="text-base font-semibold text-slate-900"
            >
              Ảnh chụp báo giá chuẩn hóa (FEAT-QTE-02)
            </h2>
            <pre className="mt-3 max-h-72 overflow-auto rounded-md bg-slate-50 p-3 font-mono text-xs text-slate-800">
              {JSON.stringify(view.snapshot.normalized, null, 2)}
            </pre>
          </section>
        </>
      ) : null}
    </div>
  );
}

export function QuoteSnapshotPanel({ snapshotId }: { snapshotId: string }) {
  return (
    <SessionScreen
      title="Bằng chứng báo giá bất biến"
      intro="Xem lại mức giá đã chọn, mã băm SHA-256 trao đổi với hãng và kết quả xác minh toàn vẹn để phục vụ đối soát và khiếu nại (FEAT-QTE-03)."
    >
      {(token, onSessionInvalid) => (
        <QuoteSnapshotContent
          snapshotId={snapshotId}
          token={token}
          onSessionInvalid={onSessionInvalid}
        />
      )}
    </SessionScreen>
  );
}
