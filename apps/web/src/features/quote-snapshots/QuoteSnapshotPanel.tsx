'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, Clock3, FileCheck, Receipt, RefreshCw, Wallet } from 'lucide-react';
import { CorrelationId, LoadingPanel } from '@/components/notifications/StatePanels';
import { EmptyState } from '@/components/ui/EmptyState';
import { SectionCard } from '@/components/ui/SectionCard';
import { StatCard } from '@/components/ui/StatCard';
import { StatusBadge } from '@/components/ui/StatusBadge';
import { isUuid } from '@/features/cod-ledger/cod-ledger-api';
import { CARRIER_LABEL, formatTimestamp } from '@/features/cod-ledger/labels';
import { type SessionInvalid, SessionScreen } from '@/features/cod-ledger/SessionScreen';
import { beginLedgerSession, isCurrentSession } from '@/features/cod-ledger/session-end';
import { formatVnd } from '@/features/finding-cases/case-labels';
import { EXPIRY_SOURCE_LABEL } from '@/features/live-quotes/normalized-quote';
import {
  type DecodedQuoteSnapshot,
  fetchQuoteSnapshot,
  QuoteSnapshotError,
} from './quote-snapshots-api';

const FORBIDDEN_LINKS = [
  { href: '/shipping-options/compare', label: 'So sánh báo giá trực tiếp' },
  { href: '/dashboard', label: 'Về trang tổng quan' },
];

const SERVICE_NAMES = new Map([
  ['STANDARD', 'Giao tiêu chuẩn'],
  ['EXPRESS', 'Giao nhanh'],
  ['ECONOMY', 'Giao tiết kiệm'],
]);

function ExchangeEvidence({
  title,
  exchange,
}: {
  title: string;
  exchange: DecodedQuoteSnapshot['request'];
}) {
  return (
    <div className="min-w-0 space-y-2">
      <h3 className="text-sm font-semibold">{title}</h3>
      <p className="break-all font-mono text-meta text-(--text-secondary)">
        SHA-256: {exchange.sha256}
      </p>
      {exchange.body === null ? (
        <p className="text-sm text-(--text-secondary)">Đã ẩn nội dung</p>
      ) : (
        <details className="text-sm text-(--text-secondary)">
          <summary className="cursor-pointer">Xem nội dung gốc</summary>
          <pre
            tabIndex={0}
            role="region"
            aria-label={title}
            className="mt-2 max-h-60 overflow-auto rounded-md bg-(--bg-subtle) p-3 font-mono text-xs"
          >
            {exchange.body}
          </pre>
        </details>
      )}
    </div>
  );
}

function QuoteSnapshotEvidence({
  snapshot,
  correlationId,
}: {
  snapshot: DecodedQuoteSnapshot;
  correlationId: string;
}) {
  const verified = snapshot.integrity === 'VERIFIED';
  const service = SERVICE_NAMES.get(snapshot.service_code);
  return (
    <>
      <div
        role={verified ? 'status' : 'alert'}
        className={`flex flex-wrap items-start gap-2 rounded-lg border px-4 py-3 text-sm ${
          verified
            ? 'border-(--status-ok-border) bg-(--status-ok-bg) text-(--status-ok-text)'
            : 'border-(--status-risk-border) bg-(--status-risk-bg) text-(--status-risk-text)'
        }`}
      >
        <StatusBadge
          tone={verified ? 'ok' : 'risk'}
          icon="auto"
          label={verified ? 'Đã xác minh' : 'Có sai lệch'}
        />
        <p className="min-w-0 flex-1">
          {verified
            ? 'Toàn vẹn bằng chứng đã xác minh: dữ liệu yêu cầu và phản hồi đều khớp mã băm ghi nhận ban đầu.'
            : 'Cảnh báo sai lệch toàn vẹn: dữ liệu lưu trữ không khớp mã băm ban đầu. Không dùng bản ghi này làm căn cứ tranh chấp cước phí.'}
        </p>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        <StatCard
          label="Tổng phí phải trả"
          value={formatVnd(snapshot.total_payable_vnd)}
          tone={snapshot.total_payable_vnd === 0 ? 'neutral' : 'brand'}
          icon={Wallet}
        />
        <StatCard
          label="Thời hạn hiệu lực báo giá"
          value={
            <span className="text-base tabular-nums">{formatTimestamp(snapshot.expires_at)}</span>
          }
          hint={EXPIRY_SOURCE_LABEL[snapshot.expiry_source]}
          tone="info"
          icon={Clock3}
        />
        <StatCard
          label="Thời điểm ghi nhận"
          value={
            <span className="text-base tabular-nums">{formatTimestamp(snapshot.captured_at)}</span>
          }
          hint={`Nhận từ hãng: ${formatTimestamp(snapshot.received_at)}`}
          tone="info"
          icon={Receipt}
        />
      </div>

      <SectionCard
        title={`${CARRIER_LABEL[snapshot.carrier_code]} · ${service ?? 'Dịch vụ vận chuyển'}`}
        icon={FileCheck}
      >
        {!service && (
          <p
            className="truncate font-mono text-meta text-(--text-muted)"
            title={snapshot.service_code}
          >
            {snapshot.service_code}
          </p>
        )}
        <details className="text-sm text-(--text-secondary)">
          <summary className="cursor-pointer">Chi tiết kỹ thuật</summary>
          <dl className="mt-3 grid gap-2 sm:grid-cols-2">
            <div>
              <dt>Mã bản lưu</dt>
              <dd className="break-all font-mono">{snapshot.id}</dd>
            </div>
            <div>
              <dt>Mã đơn hàng</dt>
              <dd className="break-all font-mono">{snapshot.order_id}</dd>
            </div>
            <div>
              <dt>Phiên bản kết nối hãng</dt>
              <dd className="break-all font-mono">{snapshot.adapter_version}</dd>
            </div>
            <div>
              <dt>Phiên bản danh mục phí</dt>
              <dd className="break-all font-mono">{snapshot.fee_catalog_revision}</dd>
            </div>
          </dl>
          <CorrelationId value={correlationId} />
        </details>
      </SectionCard>

      <SectionCard title="Bằng chứng trao đổi với hãng" icon={FileCheck}>
        {snapshot.request.body === null || snapshot.response.body === null ? (
          <p
            role="note"
            className="mb-4 rounded-lg border border-(--status-warn-border) bg-(--status-warn-bg) p-3 text-sm text-(--status-warn-text)"
          >
            Nội dung có thể chứa địa chỉ hoặc số điện thoại nên đã được ẩn khi bạn chưa có quyền xem
            thông tin người nhận. Mã băm và trạng thái toàn vẹn vẫn hiển thị.
          </p>
        ) : null}
        <div className="grid gap-4 lg:grid-cols-2">
          <ExchangeEvidence title="Yêu cầu gửi hãng" exchange={snapshot.request} />
          <ExchangeEvidence title="Phản hồi từ hãng" exchange={snapshot.response} />
        </div>
      </SectionCard>

      <SectionCard title="Ảnh chụp báo giá chuẩn hóa" icon={Receipt}>
        <p className="mb-2 text-sm text-(--text-secondary)">
          Bản dữ liệu chuẩn hóa đã lưu cùng báo giá để phục vụ đối soát.
        </p>
        <details className="text-sm text-(--text-secondary)">
          <summary className="cursor-pointer">Xem bản dữ liệu chuẩn hóa</summary>
          <pre
            tabIndex={0}
            role="region"
            aria-label="Dữ liệu báo giá chuẩn hóa"
            className="mt-2 max-h-72 overflow-auto rounded-md bg-(--bg-subtle) p-3 font-mono text-xs"
          >
            {JSON.stringify(snapshot.normalized, null, 2)}
          </pre>
        </details>
      </SectionCard>
    </>
  );
}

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
    <div className="console-stack">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link href="/shipping-options/compare" className="btn-secondary">
          <ArrowLeft size={16} aria-hidden="true" />
          Về trang so sánh báo giá
        </Link>
        {validId ? (
          <button
            type="button"
            onClick={handleRetry}
            disabled={view.kind === 'loading'}
            className="btn-secondary"
          >
            <RefreshCw size={16} aria-hidden="true" />
            Xác minh lại toàn vẹn
          </button>
        ) : null}
      </div>

      {view.kind === 'loading' && (
        <LoadingPanel label="Đang tải ảnh chụp báo giá bất biến và xác minh băm SHA-256..." />
      )}
      {view.kind === 'forbidden' && (
        <EmptyState
          kind="forbidden"
          testId="state-forbidden"
          title="Bạn không có quyền xem bằng chứng báo giá"
          description="Liên hệ chủ cửa hàng để được cấp quyền xem đơn hàng và bằng chứng báo giá."
          details={view.correlationId}
          action={
            <div className="flex flex-wrap justify-center gap-2">
              {FORBIDDEN_LINKS.map((link) => (
                <Link key={link.href} href={link.href} className="btn-secondary">
                  {link.label}
                </Link>
              ))}
            </div>
          }
        />
      )}
      {view.kind === 'error' && (
        <EmptyState
          kind="error"
          testId="state-error"
          title="Không thể tải ảnh chụp báo giá"
          description={view.message}
          details={view.correlationId}
          action={
            <button type="button" onClick={handleRetry} className="btn-secondary">
              Thử lại
            </button>
          }
        />
      )}
      {view.kind === 'ready' && (
        <QuoteSnapshotEvidence snapshot={view.snapshot} correlationId={view.correlationId} />
      )}
    </div>
  );
}

export function QuoteSnapshotPanel({ snapshotId }: { snapshotId: string }) {
  return (
    <SessionScreen
      headerIcon={FileCheck}
      discloseReference
      title="Bằng chứng báo giá bất biến"
      intro="Xem lại mức giá đã chọn, mã băm SHA-256 trao đổi với hãng và kết quả xác minh toàn vẹn để phục vụ đối soát và khiếu nại."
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
