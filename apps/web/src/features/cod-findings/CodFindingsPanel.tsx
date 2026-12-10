'use client';

import type { CodCheck, CodResultPage } from '@shipde/contracts';
import Link from 'next/link';
import { ArrowLeft, ClipboardCheck, RefreshCw, TriangleAlert } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { CorrelationId, LoadingPanel } from '@/components/notifications/StatePanels';
import { EmptyState } from '@/components/ui/EmptyState';
import { FilterBar } from '@/components/ui/FilterBar';
import { SectionCard } from '@/components/ui/SectionCard';
import { StatCard } from '@/components/ui/StatCard';
import { StatusBadge, type StatusTone } from '@/components/ui/StatusBadge';
import { isUuid } from '@/features/cod-ledger/cod-ledger-api';
import { type SessionInvalid, SessionScreen } from '@/features/cod-ledger/SessionScreen';
import { beginLedgerSession, isCurrentSession } from '@/features/cod-ledger/session-end';
import { formatVnd } from '@/features/finding-cases/case-labels';
import {
  type CodFindingOutcome,
  CodFindingsError,
  fetchStatementCodFindings,
  runStatementCodCheck,
} from './cod-findings-api';

const OUTCOMES: Record<CodFindingOutcome, { label: string; tone: StatusTone }> = {
  MATCHED: { label: 'Khớp COD', tone: 'ok' },
  COD_SHORT: { label: 'HVC báo thiếu COD', tone: 'risk' },
  COD_OVER: { label: 'HVC báo thừa COD', tone: 'warn' },
  NO_SHIPMENT: { label: 'Không thấy vận đơn', tone: 'warn' },
  UNVERIFIABLE: { label: 'Chưa kiểm chứng được', tone: 'info' },
};

const OUTCOME_OPTIONS = [
  'COD_SHORT',
  'COD_OVER',
  'MATCHED',
  'NO_SHIPMENT',
  'UNVERIFIABLE',
] as const;

const SHIPMENT_STATUS: Partial<Record<string, string>> = {
  DRAFT: 'Nháp',
  PICKING: 'Đang lấy hàng',
  IN_TRANSIT: 'Đang vận chuyển',
  OUT_FOR_DELIVERY: 'Đang giao',
  DELIVERED: 'Đã giao',
  RETURNING: 'Đang hoàn',
  RETURNED: 'Đã hoàn',
  CANCELLED: 'Đã hủy',
  LOST: 'Thất lạc',
  DAMAGED: 'Hư hỏng',
};

const TABLE_COLUMNS = [
  'Dòng #',
  'Mã vận đơn',
  'Trạng thái vận đơn',
  'Kết quả',
  'COD HVC báo',
  'COD dự kiến',
  'Chênh lệch',
  'Nghi ngờ',
];

const DESKTOP_QUERY = '(min-width: 48rem)';
function subscribeDesktop(onChange: () => void) {
  const query = window.matchMedia(DESKTOP_QUERY);
  query.addEventListener('change', onChange);
  return () => query.removeEventListener('change', onChange);
}
function isDesktop() {
  return window.matchMedia(DESKTOP_QUERY).matches;
}
function serverDesktop() {
  return false;
}

function formatAmount(amount: number | null) {
  return amount === null ? '—' : formatVnd(amount);
}

function FindingRows({ items }: { items: CodResultPage['items'] }) {
  const desktop = useSyncExternalStore(subscribeDesktop, isDesktop, serverDesktop);
  return (
    <div
      role="region"
      aria-label="Bảng kết quả đối chiếu COD"
      tabIndex={0}
      className={`focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--border-focus) ${desktop ? 'overflow-x-auto rounded-lg border border-(--border-card)' : ''}`}
    >
      {desktop ? (
        <table className="w-full text-sm">
          <thead className="bg-(--bg-subtle) text-left text-xs text-(--text-secondary)">
            <tr>
              {TABLE_COLUMNS.map((label, index) => (
                <th
                  key={label}
                  scope="col"
                  className={`px-3 py-2 ${index >= 4 ? 'text-right' : ''}`}
                >
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {items.map((item) => (
              <tr key={item.row_number} className="border-t border-(--border-card) align-top">
                <td className="px-3 py-2 tabular-nums">#{item.row_number}</td>
                <td className="max-w-40 px-3 py-2 font-medium">
                  <span className="block truncate" title={item.waybill}>
                    {item.waybill}
                  </span>
                </td>
                <td className="max-w-40 px-3 py-2">
                  <ShipmentStatus status={item.shipment_status} />
                </td>
                <td className="whitespace-nowrap px-3 py-2">
                  <StatusBadge {...OUTCOMES[item.outcome]} status={item.outcome} />
                </td>
                {findingAmounts(item).map(({ label, value, risk }) => (
                  <td
                    key={label}
                    className={`whitespace-nowrap px-3 py-2 text-right tabular-nums ${risk ? 'font-semibold text-(--status-risk-text)' : ''}`}
                  >
                    {value}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <ul
          role="list"
          aria-label="Kết quả theo từng dòng"
          className="divide-y divide-(--border-card)"
        >
          {items.map((item) => (
            <li key={item.row_number} className="space-y-2 py-3 first:pt-0 last:pb-0">
              <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2">
                  <span className="shrink-0 text-meta tabular-nums text-(--text-muted)">
                    #{item.row_number}
                  </span>
                  <strong className="truncate" title={item.waybill}>
                    {item.waybill}
                  </strong>
                </div>
                <StatusBadge {...OUTCOMES[item.outcome]} status={item.outcome} />
              </div>
              <dl className="space-y-1 text-sm">
                <div className="flex justify-between gap-3">
                  <dt className="text-(--text-secondary)">Trạng thái vận đơn</dt>
                  <dd className="min-w-0 text-right">
                    <ShipmentStatus status={item.shipment_status} />
                  </dd>
                </div>
                {findingAmounts(item).map(({ label, value, risk }) => (
                  <div key={label} className="flex justify-between gap-3">
                    <dt className="text-(--text-secondary)">{label}</dt>
                    <dd
                      className={`whitespace-nowrap text-right tabular-nums ${risk ? 'font-semibold text-(--status-risk-text)' : ''}`}
                    >
                      {value}
                    </dd>
                  </div>
                ))}
              </dl>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function ShipmentStatus({ status }: { status: string | null }) {
  const label = status && Object.hasOwn(SHIPMENT_STATUS, status) ? SHIPMENT_STATUS[status] : null;
  const fallback = status && /^[A-Z][A-Z_]{0,39}$/.test(status) ? status : '—';
  const text = label ?? fallback;
  return (
    <span className={`block truncate ${label ? '' : 'text-(--text-muted)'}`} title={text}>
      {text}
    </span>
  );
}

function findingAmounts(item: CodResultPage['items'][number]) {
  return [
    { label: TABLE_COLUMNS[4], value: formatAmount(item.carrier_cod_vnd) },
    { label: TABLE_COLUMNS[5], value: formatAmount(item.expected_cod_vnd) },
    { label: TABLE_COLUMNS[6], value: formatAmount(item.difference_vnd) },
    { label: TABLE_COLUMNS[7], value: formatAmount(item.suspected_amount_vnd), risk: true },
  ];
}

const FORBIDDEN_LINKS = [
  { href: '/reconciliation/carrier-statements', label: 'Về bảng kê hãng vận chuyển' },
  { href: '/dashboard', label: 'Về trang tổng quan' },
];

type ViewState =
  | { kind: 'loading' }
  | { kind: 'not-run'; correlationId: string | null }
  | { kind: 'forbidden'; correlationId: string | null }
  | { kind: 'error'; message: string; correlationId: string | null }
  | { kind: 'ready'; page: CodResultPage; correlationId: string };

function CodFindingsContent({
  importId,
  token,
  onSessionInvalid,
}: {
  importId: string;
  token: string;
  onSessionInvalid: SessionInvalid;
}) {
  const validId = isUuid(importId);
  const [outcomeFilter, setOutcomeFilter] = useState<'ALL' | CodFindingOutcome>('ALL');
  const [cursor, setCursor] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);
  const [view, setView] = useState<ViewState>(() =>
    validId
      ? { kind: 'loading' }
      : {
          kind: 'error',
          message: 'Không tìm thấy bản nhập bảng kê trong phạm vi tài khoản hãng được cấp.',
          correlationId: null,
        }
  );
  const [summary, setSummary] = useState<{ check: CodCheck; created: boolean } | null>(null);
  const [runningCheck, setRunningCheck] = useState(false);
  const [actionError, setActionError] = useState<{
    message: string;
    correlationId: string | null;
  } | null>(null);

  const abortRef = useRef<AbortController | null>(null);

  const reloadList = useCallback(
    (nextOutcome?: 'ALL' | CodFindingOutcome, nextCursor?: string | null) => {
      setView({ kind: 'loading' });
      if (nextOutcome !== undefined) setOutcomeFilter(nextOutcome);
      if (nextCursor !== undefined) setCursor(nextCursor);
      setReloadTick((n) => n + 1);
    },
    []
  );

  useEffect(() => {
    if (!validId) return;
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    const session = beginLedgerSession(token);
    const tick = reloadTick;

    fetchStatementCodFindings(
      importId,
      {
        outcome: outcomeFilter === 'ALL' ? null : outcomeFilter,
        limit: 50,
        cursor,
      },
      ctrl.signal
    )
      .then((res) => {
        if (tick !== reloadTick || !isCurrentSession(session)) return;
        setView({
          kind: 'ready',
          page: res.page,
          correlationId: res.correlationId,
        });
      })
      .catch((err: unknown) => {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        if (!isCurrentSession(session)) return;
        if (err instanceof CodFindingsError) {
          if (err.kind === 'session' || err.kind === 'stale-session') {
            onSessionInvalid(session, err.correlationId);
            return;
          }
          if (err.kind === 'check-not-run') {
            setView({ kind: 'not-run', correlationId: err.correlationId });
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
          message: 'Hệ thống đối chiếu COD tạm thời không phản hồi. Vui lòng thử lại sau.',
          correlationId: null,
        });
      });

    return () => {
      ctrl.abort();
    };
  }, [cursor, importId, onSessionInvalid, outcomeFilter, reloadTick, token, validId]);

  const handleRunCheck = useCallback(async () => {
    setActionError(null);
    const session = beginLedgerSession(token);
    setRunningCheck(true);
    try {
      const res = await runStatementCodCheck(importId);
      if (!isCurrentSession(session)) return;
      setSummary({ check: res.check, created: res.created });
      reloadList(outcomeFilter, null);
    } catch (err) {
      if (!isCurrentSession(session)) return;
      if (err instanceof CodFindingsError) {
        if (err.kind === 'session' || err.kind === 'stale-session') {
          onSessionInvalid(session, err.correlationId);
          return;
        }
        setActionError({ message: err.message, correlationId: err.correlationId });
        return;
      }
      setActionError({
        message: 'Không thể chạy kiểm tra đối chiếu COD.',
        correlationId: null,
      });
    } finally {
      setRunningCheck(false);
    }
  }, [importId, onSessionInvalid, outcomeFilter, reloadList, token]);

  return (
    <div className="console-stack">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link href="/reconciliation/carrier-statements" className="btn-secondary">
          <ArrowLeft aria-hidden="true" size={16} />
          Quay lại bảng kê hãng vận chuyển
        </Link>
        {validId ? (
          <button
            type="button"
            disabled={runningCheck}
            onClick={() => {
              void handleRunCheck();
            }}
            className="btn-secondary"
          >
            <ClipboardCheck aria-hidden="true" size={16} />
            {summary ? 'Xem lại tóm tắt kiểm tra' : 'Chạy / tải tóm tắt kiểm tra COD'}
          </button>
        ) : null}
      </div>

      <div
        role="note"
        className="flex items-start gap-2 rounded-lg border border-(--status-warn-border) bg-(--status-warn-bg) p-3 text-sm text-(--status-warn-text)"
      >
        <TriangleAlert aria-hidden="true" size={16} className="mt-0.5 shrink-0" />
        <p>
          Số tiền chênh lệch COD chỉ mang tính nghi ngờ, chưa phải số tiền đã xác minh hay chấp nhận
          bồi hoàn.
        </p>
      </div>

      {actionError ? (
        <SectionCard>
          <EmptyState
            kind="error"
            variant="plain"
            title="Không thể tải tóm tắt kiểm tra COD"
            description={actionError.message}
            details={actionError.correlationId}
          />
        </SectionCard>
      ) : null}

      {summary ? (
        <section aria-labelledby="cod-check-summary-heading" className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 id="cod-check-summary-heading" className="console-card-title">
              Tóm tắt kiểm tra COD ({summary.check.line_count} dòng)
            </h2>
            <StatusBadge
              tone={summary.created ? 'ok' : 'info'}
              label={summary.created ? 'Vừa chạy kiểm tra' : 'Kết quả đã lưu'}
            />
          </div>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-5">
            {(Object.keys(OUTCOMES) as CodFindingOutcome[]).map((key) => {
              const outcome = OUTCOMES[key];
              const value = summary.check.counts[key];
              return (
                <StatCard
                  key={key}
                  label={outcome.label}
                  value={value}
                  valueText={String(value)}
                  tone={value === 0 ? 'neutral' : outcome.tone}
                />
              );
            })}
          </div>
        </section>
      ) : null}

      {view.kind === 'loading' ? (
        <LoadingPanel label="Đang tải kết quả đối chiếu COD của bảng kê..." />
      ) : null}

      {view.kind === 'not-run' ? (
        <SectionCard>
          <EmptyState
            variant="plain"
            title="Bảng kê chưa được chạy kiểm tra COD"
            description="Chạy kiểm tra lần đầu cho bảng kê đã chuẩn bị. Kết quả được lưu cố định theo từng dòng."
            details={view.correlationId}
            action={
              <button
                type="button"
                disabled={runningCheck}
                onClick={() => {
                  void handleRunCheck();
                }}
                className="btn-primary"
              >
                <ClipboardCheck aria-hidden="true" size={16} />
                Chạy kiểm tra COD lần đầu
              </button>
            }
          />
        </SectionCard>
      ) : null}

      {view.kind === 'forbidden' ? (
        <SectionCard testId="state-forbidden">
          <EmptyState
            kind="forbidden"
            variant="plain"
            title="Bạn chưa có quyền xem mục này"
            description="Tài khoản không có đủ quyền hoặc có vận đơn trong bảng kê nằm ngoài phạm vi chi nhánh/kho được cấp."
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
        </SectionCard>
      ) : null}

      {view.kind === 'error' ? (
        <SectionCard testId="state-error">
          <EmptyState
            kind="error"
            variant="plain"
            title="Không thể tải kết quả đối chiếu COD"
            description={view.message}
            details={view.correlationId}
            action={
              <button
                type="button"
                className="btn-secondary"
                onClick={() => reloadList(outcomeFilter, cursor)}
              >
                <RefreshCw aria-hidden="true" size={16} />
                Thử lại
              </button>
            }
          />
        </SectionCard>
      ) : null}

      {view.kind === 'ready' ? (
        <SectionCard
          title={`Danh sách kết quả đối chiếu COD theo từng dòng (${view.page.items.length})`}
        >
          <div className="space-y-4">
            <CorrelationId disclosure value={view.correlationId} />
            <FilterBar
              label="Lọc đối chiếu COD"
              idPrefix="cod-findings"
              fields={[]}
              onChange={() => {}}
              onClear={() => reloadList('ALL', null)}
              showClear={false}
            >
              <div className="filter-bar-field">
                <label htmlFor="cod-outcome-filter">Lọc theo kết quả</label>
                <select
                  id="cod-outcome-filter"
                  value={outcomeFilter}
                  onChange={(event) => {
                    reloadList(event.target.value as 'ALL' | CodFindingOutcome, null);
                  }}
                  className="modern-input h-10 w-full rounded-md px-3"
                >
                  <option value="ALL">Tất cả kết quả</option>
                  {OUTCOME_OPTIONS.map((outcome) => (
                    <option key={outcome} value={outcome}>
                      {OUTCOMES[outcome].label}
                    </option>
                  ))}
                </select>
              </div>
            </FilterBar>
            {view.page.items.length === 0 ? (
              <EmptyState
                variant="plain"
                kind={outcomeFilter === 'ALL' ? 'first-use' : 'filtered'}
                title="Không có dòng nào phù hợp bộ lọc hiện tại."
              />
            ) : (
              <FindingRows items={view.page.items} />
            )}

            {view.page.next_cursor ? (
              <button
                type="button"
                onClick={() => reloadList(outcomeFilter, view.page.next_cursor)}
                className="btn-secondary"
              >
                Tải trang tiếp theo
              </button>
            ) : null}
          </div>
        </SectionCard>
      ) : null}
    </div>
  );
}

export function CodFindingsPanel({ importId }: { importId: string }) {
  return (
    <SessionScreen
      title="Đối chiếu chênh lệch COD trên bảng kê"
      intro="Chạy đối chiếu COD cho bảng kê đã chuẩn bị và rà soát từng dòng theo kết quả."
      headerIcon={ClipboardCheck}
      discloseReference
    >
      {(token, onSessionInvalid) => (
        <CodFindingsContent importId={importId} token={token} onSessionInvalid={onSessionInvalid} />
      )}
    </SessionScreen>
  );
}
