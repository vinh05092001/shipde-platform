'use client';

import type { CodDrillDown, CodDrillDownMatchStatus } from '@shipde/contracts';
import { ArrowLeft, Calculator, FileSearch, RefreshCw, Wallet } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { CorrelationId, LoadingPanel } from '@/components/notifications/StatePanels';
import { EmptyState } from '@/components/ui/EmptyState';
import { SectionCard } from '@/components/ui/SectionCard';
import { StatCard, type StatCardTone } from '@/components/ui/StatCard';
import { StatusBadge, type StatusTone } from '@/components/ui/StatusBadge';
import { isUuid } from '@/features/cod-ledger/cod-ledger-api';
import {
  CARRIER_LABEL,
  formatTimestamp,
  STATE_BADGE,
  STATE_HINT,
} from '@/features/cod-ledger/labels';
import { type SessionInvalid, SessionScreen } from '@/features/cod-ledger/SessionScreen';
import { beginLedgerSession, isCurrentSession } from '@/features/cod-ledger/session-end';
import { formatVnd } from '@/features/finding-cases/case-labels';
import { CodDrillDownError, fetchCodLedgerDrillDown } from './cod-drill-down-api';

const MATCH_STATUS: Record<CodDrillDownMatchStatus, { label: string; tone: StatusTone }> = {
  MATCHED_EXACT: { label: 'Khớp chính xác', tone: 'ok' },
  MATCHED_FUZZY: { label: 'Khớp mờ (loại trừ)', tone: 'warn' },
  AMBIGUOUS: { label: 'Mơ hồ (loại trừ)', tone: 'risk' },
  UNMATCHED: { label: 'Chưa khớp (loại trừ)', tone: 'neutral' },
};

const SUMMARY_TONE: Record<CodDrillDown['summary']['state'], StatusTone> = {
  AWAITING_CARRIER_REPORT: 'info',
  MATCHED: 'ok',
  SHORT: 'risk',
  OVER: 'warn',
  MULTIPLE_STATEMENTS: 'warn',
};

const FEE_LABEL: Record<string, string> = {
  COD: 'Tiền thu hộ',
  COD_FEE: 'Phí thu hộ',
  FREIGHT: 'Cước chính',
  SURCHARGE: 'Phụ phí',
  INSURANCE: 'Phí bảo hiểm',
  RETURN: 'Phí hoàn hàng',
  VAT: 'Thuế GTGT',
};

const STATEMENT_LABEL: Record<string, string> = {
  IMPORTED: 'Đã nhập',
  STAGED: 'Đã chuyển vào lô đối soát',
  PENDING: 'Đang chờ xử lý',
  PROCESSING: 'Đang xử lý',
  PROCESSED: 'Đã xử lý',
  FAILED: 'Xử lý không thành công',
};

function SourceLabel({ code, labels }: { code: string; labels: Record<string, string> }) {
  const label = Object.hasOwn(labels, code) ? labels[code] : undefined;
  if (label)
    return (
      <span className="block truncate" title={label}>
        {label}
      </span>
    );
  // Do not fall back to arbitrary text or identifiers from open-ended source metadata.
  const fallback = /^[A-Z][A-Z_]{0,31}$/.test(code) ? code : 'Chưa xác định';
  return (
    <span className="block truncate text-(--text-muted)" title={fallback}>
      {fallback}
    </span>
  );
}

const FORBIDDEN_LINKS = [
  { href: '/reconciliation/cod-ledger', label: 'Về sổ COD' },
  { href: '/dashboard', label: 'Về trang tổng quan' },
];

type ViewState =
  | { kind: 'loading' }
  | { kind: 'forbidden'; correlationId: string | null }
  | { kind: 'error'; message: string; correlationId: string | null }
  | { kind: 'ready'; drillDown: CodDrillDown; correlationId: string };

function CodDrillDownContent({
  shipmentId,
  token,
  onSessionInvalid,
}: {
  shipmentId: string;
  token: string;
  onSessionInvalid: SessionInvalid;
}) {
  const validId = isUuid(shipmentId);
  const [view, setView] = useState<ViewState>(() =>
    validId
      ? { kind: 'loading' }
      : {
          kind: 'error',
          message: 'Không tìm thấy dòng sổ COD tương ứng với vận đơn này trong phạm vi được phép.',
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

    fetchCodLedgerDrillDown(shipmentId, ctrl.signal, token)
      .then((res) => {
        if (tick !== reloadTick || !isCurrentSession(session)) return;
        setView({
          kind: 'ready',
          drillDown: res.drillDown,
          correlationId: res.correlationId,
        });
      })
      .catch((err: unknown) => {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        if (!isCurrentSession(session)) return;
        if (err instanceof CodDrillDownError) {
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
          message: 'Hệ thống đối soát tạm thời không phản hồi. Vui lòng thử lại sau.',
          correlationId: null,
        });
      });

    return () => {
      ctrl.abort();
    };
  }, [onSessionInvalid, reloadTick, shipmentId, token, validId]);

  return (
    <div className="console-stack">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link href="/reconciliation/cod-ledger" className="btn-secondary">
          <ArrowLeft aria-hidden="true" size={16} />
          Quay lại sổ đối soát COD
        </Link>
        {validId && (
          <button
            type="button"
            onClick={handleRetry}
            disabled={view.kind === 'loading'}
            className="btn-secondary"
          >
            <RefreshCw aria-hidden="true" size={16} />
            Tải lại dữ liệu nguồn
          </button>
        )}
      </div>

      {view.kind === 'loading' && (
        <LoadingPanel label="Đang tải chi tiết truy xuất nguồn và bằng chứng tệp bảng kê..." />
      )}
      {view.kind === 'forbidden' && (
        <SectionCard ariaLabel="Quyền truy cập chi tiết sổ COD">
          <div role="alert" data-testid="state-forbidden">
            <EmptyState
              kind="forbidden"
              variant="plain"
              title="Bạn không có quyền xem nội dung này (403)"
              description="Vai trò của bạn chưa được cấp quyền xem chi tiết truy xuất nguồn sổ COD."
              action={
                <div className="flex flex-wrap justify-center gap-2">
                  {FORBIDDEN_LINKS.map(({ href, label }) => (
                    <Link key={href} href={href} className="btn-secondary">
                      {label}
                    </Link>
                  ))}
                </div>
              }
            >
              <CorrelationId value={view.correlationId} disclosure />
            </EmptyState>
          </div>
        </SectionCard>
      )}
      {view.kind === 'error' && (
        <SectionCard ariaLabel="Lỗi tải chi tiết sổ COD">
          <EmptyState
            kind="error"
            variant="plain"
            title="Không thể tải chi tiết truy xuất nguồn sổ COD"
            description={view.message}
            testId="state-error"
            action={
              <button type="button" className="btn-secondary" onClick={handleRetry}>
                Thử lại
              </button>
            }
          >
            <CorrelationId value={view.correlationId} disclosure />
          </EmptyState>
        </SectionCard>
      )}
      {view.kind === 'ready' && (
        <DrillDownReady drillDown={view.drillDown} correlationId={view.correlationId} />
      )}
    </div>
  );
}

function DrillDownReady({
  drillDown,
  correlationId,
}: {
  drillDown: CodDrillDown;
  correlationId: string;
}) {
  const { summary, rule, source_rows: rows } = drillDown;
  const tone = SUMMARY_TONE[summary.state];
  const money = (value: number | null) => (value === null ? '—' : formatVnd(value));
  return (
    <>
      <SectionCard
        title={summary.tracking_code + ' · Đơn ' + summary.order_code}
        description={STATE_HINT[summary.state]}
        icon={Wallet}
      >
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm text-(--text-secondary)">
          <StatusBadge tone={tone} label={STATE_BADGE[summary.state].label} />
          <p>
            HVC: {CARRIER_LABEL[summary.carrier_code]} · Giao thành công:{' '}
            {formatTimestamp(summary.delivered_at)}
          </p>
        </div>
      </SectionCard>
      <div className="grid gap-3 sm:grid-cols-3">
        <StatCard
          label="COD dự kiến"
          value={money(summary.expected_cod_vnd)}
          tone={summary.expected_cod_vnd ? 'brand' : 'neutral'}
          icon={Wallet}
        />
        <StatCard
          label="HVC báo thu"
          value={money(summary.carrier_reported_cod_vnd)}
          tone={summary.carrier_reported_cod_vnd ? 'info' : 'neutral'}
          icon={Wallet}
        />
        <StatCard
          label="Chênh lệch (Báo − Dự kiến)"
          value={money(summary.difference_vnd)}
          tone={summary.difference_vnd ? tone : 'neutral'}
          icon={Calculator}
        />
      </div>
      <SectionCard
        title="Quy tắc áp dụng"
        description="Chỉ tính dòng khớp chính xác"
        icon={Calculator}
      >
        <p className="mb-2 text-sm tabular-nums text-(--text-secondary)">
          Tính vào tổng: {rule.counted_row_count} dòng · Loại trừ: {rule.excluded_row_count} dòng
        </p>
        <details className="text-xs text-(--text-secondary)">
          <summary className="cursor-pointer">Chi tiết kỹ thuật</summary>
          <p className="mt-1">
            Mã quy tắc: <code>{rule.rule_id}</code>
          </p>
          <p>
            Mã tra cứu: <code className="break-all">{correlationId}</code>
          </p>
        </details>
      </SectionCard>

      {drillDown.source_rows_truncated && (
        <div
          role="note"
          className="rounded-lg border border-(--status-warn-border) bg-(--status-warn-bg) px-4 py-3 text-sm text-(--status-warn-text)"
        >
          Vận đơn có hơn 200 dòng bảng kê liên kết; bảng dưới hiển thị 200 dòng cũ nhất đầu tiên. Số
          tổng hợp và bộ đếm quy tắc ở trên vẫn tính trên toàn bộ các dòng liên kết.
        </div>
      )}

      <SectionCard
        title={'Dòng bảng kê nguồn & bằng chứng tệp nhập (' + rows.length + ')'}
        description="Chỉ hiển thị siêu dữ liệu đối soát và mã băm SHA-256; không trả payload thô hay đường dẫn lưu trữ."
        icon={FileSearch}
      >
        {rows.length === 0 ? (
          <EmptyState
            kind="first-use"
            variant="plain"
            title="Chưa có dòng bảng kê nguồn"
            description="Chưa có dòng bảng kê nào của cửa hàng được liên kết với vận đơn này."
          />
        ) : (
          <div
            role="region"
            aria-label="Bảng đối chiếu dòng nguồn COD"
            tabIndex={0}
            className="min-w-0 rounded-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--border-focus)"
          >
            <table role="table" className="block w-full table-fixed text-left text-sm lg:table">
              <thead
                role="rowgroup"
                className="sr-only text-xs text-(--text-secondary) lg:not-sr-only lg:table-header-group"
              >
                <tr role="row">
                  <th scope="col" className="w-16 px-2 py-2">
                    Dòng #
                  </th>
                  <th scope="col" className="px-2 py-2">
                    Trạng thái khớp
                  </th>
                  <th scope="col" className="px-2 py-2">
                    Vai trò tính tổng
                  </th>
                  <th scope="col" className="px-2 py-2 text-right">
                    COD trên dòng
                  </th>
                  <th scope="col" className="px-2 py-2">
                    Loại dòng / Ngày trả
                  </th>
                  <th scope="col" className="px-2 py-2">
                    Kỳ bảng kê & trạng thái
                  </th>
                  <th scope="col" className="px-2 py-2">
                    Băm tệp nguồn (SHA-256)
                  </th>
                </tr>
              </thead>
              <tbody role="rowgroup" className="block lg:table-row-group">
                {rows.map((row) => (
                  <SourceRow key={row.statement_row_id} row={row} />
                ))}
              </tbody>
            </table>
          </div>
        )}
      </SectionCard>
    </>
  );
}

const cell = 'min-w-0 px-2 py-1 lg:table-cell lg:py-3';
const mobileLabel = 'block text-meta text-(--text-secondary) lg:hidden';

function SourceRow({ row }: { row: CodDrillDown['source_rows'][number] }) {
  const match = MATCH_STATUS[row.match_status];
  const counted = row.counted ? 'Đã tính vào tổng' : 'Loại trừ (chỉ lưu bằng chứng)';
  const period = row.evidence.period_start + ' → ' + row.evidence.period_end;
  const imported = formatTimestamp(row.evidence.imported_at);
  const paid = row.cod_paid_at ?? 'Chưa có ngày trả';
  const amount = formatVnd(row.cod_collected_vnd);
  return (
    <tr
      role="row"
      className="grid gap-1 border-t border-(--border-subtle) py-2 sm:grid-cols-2 lg:table-row"
    >
      <td role="cell" className={cell}>
        <span aria-hidden="true" className={mobileLabel}>
          Dòng
        </span>
        <span className="font-mono tabular-nums">#{row.line_number}</span>
      </td>
      <td role="cell" className={cell}>
        <span aria-hidden="true" className={mobileLabel}>
          Trạng thái khớp
        </span>
        <StatusBadge tone={match.tone} label={match.label} title={match.label} />
      </td>
      <td role="cell" className={cell}>
        <span aria-hidden="true" className={mobileLabel}>
          Vai trò tính tổng
        </span>
        <span className="clamp-2" title={counted}>
          {counted}
        </span>
      </td>
      <td role="cell" className={cell + ' lg:text-right'}>
        <span aria-hidden="true" className={mobileLabel}>
          COD trên dòng
        </span>
        <span className="block truncate font-semibold tabular-nums" title={amount}>
          {amount}
        </span>
      </td>
      <td role="cell" className={cell}>
        <span aria-hidden="true" className={mobileLabel}>
          Loại dòng / Ngày trả
        </span>
        <SourceLabel code={row.fee_type} labels={FEE_LABEL} />
        <span className="block truncate text-(--text-secondary)" title={paid}>
          {paid}
        </span>
      </td>
      <td role="cell" className={cell}>
        <span aria-hidden="true" className={mobileLabel}>
          Kỳ bảng kê & trạng thái
        </span>
        <span className="block truncate tabular-nums" title={period}>
          {period}
        </span>
        <div className="flex min-w-0 gap-1 text-(--text-secondary)" title={imported}>
          <SourceLabel code={row.evidence.statement_status} labels={STATEMENT_LABEL} />
          <span className="min-w-0 truncate" title={imported}>
            · {imported}
          </span>
        </div>
      </td>
      <td role="cell" className={cell}>
        <span aria-hidden="true" className={mobileLabel}>
          Băm tệp nguồn (SHA-256)
        </span>
        <code
          className="block truncate text-xs text-(--text-secondary)"
          title={row.evidence.file_sha256}
        >
          {row.evidence.file_sha256}
        </code>
      </td>
    </tr>
  );
}

export function CodDrillDownPanel({ shipmentId }: { shipmentId: string }) {
  return (
    <SessionScreen
      title="Truy xuất nguồn dòng sổ COD"
      headerIcon={FileSearch}
      discloseReference
      intro="Từ số liệu tổng hợp của vận đơn về đúng dòng bảng kê hãng, quy tắc áp dụng và bằng chứng SHA-256 của tệp nhập."
    >
      {(token, onSessionInvalid) => (
        <CodDrillDownContent
          shipmentId={shipmentId}
          token={token}
          onSessionInvalid={onSessionInvalid}
        />
      )}
    </SessionScreen>
  );
}
