'use client';

import type { AuditRun } from '@shipde/contracts';
import { useCallback, useRef, useState } from 'react';
import Link from 'next/link';
import { ClipboardCheck, Clock, FileSearch, History, RefreshCw, Search } from 'lucide-react';
import { CorrelationId, LoadingPanel } from '@/components/notifications/StatePanels';
import { EmptyState } from '@/components/ui/EmptyState';
import { FilterBar } from '@/components/ui/FilterBar';
import { SectionCard } from '@/components/ui/SectionCard';
import { StatCard } from '@/components/ui/StatCard';
import { StatusBadge, type StatusTone } from '@/components/ui/StatusBadge';
import { CARRIER_LABEL } from '@/features/carriers/fallback/labels';
import { isUuid } from '@/features/cod-ledger/cod-ledger-api';
import { type SessionInvalid, SessionScreen } from '@/features/cod-ledger/SessionScreen';
import { beginLedgerSession, isCurrentSession } from '@/features/cod-ledger/session-end';
import { formatVnd } from '@/features/finding-cases/case-labels';
import {
  AuditRunError,
  createShipmentAuditRun,
  fetchAuditRun,
  generateAuditIdempotencyKey,
  validateCreateAuditRunArgs,
} from './audit-runs-api';

const STATUS_LABELS: Record<AuditRun['result']['status'], { label: string; tone: StatusTone }> = {
  CALCULATED: { label: 'Đã tính phí dự kiến', tone: 'ok' },
  DATA_INCOMPLETE: { label: 'Thiếu dữ liệu', tone: 'warn' },
  NO_RATE: { label: 'Chưa có biểu phí', tone: 'info' },
  RATE_AMBIGUOUS: { label: 'Biểu phí chồng lấn', tone: 'risk' },
};

const FEE_LABELS: Record<string, string> = {
  BASE_FREIGHT: 'Cước cơ bản',
  SURCHARGE: 'Phụ phí',
  COD_FEE: 'Phí thu hộ',
  VAT: 'Thuế giá trị gia tăng',
};

function displayLabel(labels: Record<string, string>, key: string) {
  return Object.hasOwn(labels, key) ? labels[key] : key;
}

function RecordReference({
  children,
  summary = 'Chi tiết kỹ thuật',
}: {
  children: React.ReactNode;
  summary?: string;
}) {
  return (
    <details className="space-y-1 text-meta text-(--text-secondary)">
      <summary className="cursor-pointer">{summary}</summary>
      <div className="wrap-anywhere">{children}</div>
    </details>
  );
}

const FOCUS_RING =
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--border-focus)';

const FIELD_CLASS = `mt-1 block min-h-11 w-full rounded-lg border border-(--text-muted) bg-(--bg-card) px-3 py-2 text-sm text-(--text-primary) placeholder:text-(--text-muted) focus-visible:border-(--border-focus) ${FOCUS_RING}`;

const SECONDARY_BUTTON_CLASS = `btn-secondary min-h-11 justify-center ${FOCUS_RING}`;

const PRIMARY_BUTTON_CLASS = `btn-primary min-h-11 justify-center ${FOCUS_RING}`;

const ROUTE_LABELS: Record<'INTRA_PROVINCE' | 'INTER_PROVINCE', string> = {
  INTRA_PROVINCE: 'Nội tỉnh',
  INTER_PROVINCE: 'Liên tỉnh',
};

const WEIGHT_BASIS_LABELS: Record<'CARRIER_CHARGED' | 'SHOP_DECLARED' | 'VOLUMETRIC', string> = {
  CARRIER_CHARGED: 'Cân nặng HVC tính phí',
  SHOP_DECLARED: 'Cân nặng cửa hàng khai báo',
  VOLUMETRIC: 'Cân nặng quy đổi thể tích',
};

const REASON_LABELS: Record<AuditRun['result']['reasons'][number], string> = {
  WEIGHT_MISSING: 'Thiếu cân nặng hợp lệ',
  DIMENSIONS_INVALID: 'Kích thước kiện hàng không hợp lệ',
  ROUTE_UNRESOLVED: 'Chưa xác định được tuyến tỉnh gửi/nhận',
  NO_RATE_CARD: 'Không tìm thấy bảng giá hiệu lực',
  RATE_CARD_OVERLAP: 'Nhiều bảng giá chồng lấn thời gian hiệu lực',
  RATE_CARD_INVALID: 'Bảng giá không hợp lệ',
  NO_TIER: 'Không có bậc cân nặng phù hợp',
  TIER_OVERLAP: 'Các bậc cân nặng bị chồng lấn',
  TIER_INVALID: 'Bậc cân nặng không hợp lệ',
  TOO_MANY_TIERS: 'Số lượng bậc cân nặng vượt giới hạn',
  ZONE_UNRESOLVED: 'Chưa xác định được vùng cước',
  ZONE_NOT_PRICED: 'Vùng cước chưa được định giá',
  ABOVE_LAST_BRACKET: 'Vượt quá bậc cân nặng cao nhất',
  AMOUNT_OUT_OF_RANGE: 'Số tiền vượt ngưỡng số nguyên an toàn',
};

const FORBIDDEN_LINKS = [
  { href: '/reconciliation/audit-dashboard', label: 'Về bảng kiểm toán' },
  { href: '/dashboard', label: 'Về trang tổng quan' },
];

function formatWeight(grams: number | null): string {
  if (grams === null) return '—';
  return `${grams.toLocaleString('vi-VN')} g`;
}

function formatDimensions(dims: AuditRun['inputs']['shipment']['dimensions']): string {
  if (!dims) return 'Không có';
  const l = dims.length ?? '—';
  const w = dims.width ?? '—';
  const h = dims.height ?? '—';
  return `${l} × ${w} × ${h} cm`;
}

type ViewState =
  | { kind: 'idle' }
  | { kind: 'loading'; label: string }
  | { kind: 'forbidden'; correlationId: string | null }
  | { kind: 'error'; message: string; correlationId: string | null; retryKind: 'run' | 'lookup' }
  | {
      kind: 'ready';
      run: AuditRun;
      source: 'created' | 'replayed' | 'loaded';
      correlationId: string;
    };

function AuditRunsContent({
  token,
  onSessionInvalid,
}: {
  token: string;
  onSessionInvalid: SessionInvalid;
}) {
  const [shipmentId, setShipmentId] = useState('');
  const [idempotencyKey, setIdempotencyKey] = useState(() => generateAuditIdempotencyKey());
  const [lookupRunId, setLookupRunId] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [invalidField, setInvalidField] = useState<'shipmentId' | 'idempotencyKey' | null>(null);
  const [lookupInvalid, setLookupInvalid] = useState(false);
  const [rerunNotice, setRerunNotice] = useState<string | null>(null);
  const [view, setView] = useState<ViewState>({ kind: 'idle' });
  const [history, setHistory] = useState<AuditRun[]>([]);

  const abortRef = useRef<AbortController | null>(null);
  const idempotencyInputRef = useRef<HTMLInputElement | null>(null);
  const shipmentInputRef = useRef<HTMLInputElement | null>(null);
  const lookupInputRef = useRef<HTMLInputElement | null>(null);

  const recordRun = useCallback((run: AuditRun) => {
    setHistory((prev) => {
      const filtered = prev.filter((item) => item.id !== run.id);
      return [run, ...filtered].slice(0, 10);
    });
  }, []);

  const handleRunSubmit = useCallback(
    async (e?: React.FormEvent) => {
      if (e) e.preventDefault();
      setFormError(null);
      setLookupError(null);
      setLookupInvalid(false);
      setRerunNotice(null);

      const validated = validateCreateAuditRunArgs(shipmentId, idempotencyKey);
      if ('error' in validated) {
        setFormError(validated.error);
        const field = isUuid(shipmentId.trim()) ? 'idempotencyKey' : 'shipmentId';
        setInvalidField(field);
        (field === 'shipmentId' ? shipmentInputRef : idempotencyInputRef).current?.focus();
        return;
      }
      setInvalidField(null);

      abortRef.current?.abort();
      const ctrl = new AbortController();
      abortRef.current = ctrl;
      const session = beginLedgerSession(token);
      setView({ kind: 'loading', label: 'Đang chạy kiểm toán bất biến cho vận đơn...' });

      try {
        const res = await createShipmentAuditRun(
          validated.shipmentId,
          validated.idempotencyKey,
          ctrl.signal,
          token
        );
        if (!isCurrentSession(session)) return;
        recordRun(res.run);
        setView({
          kind: 'ready',
          run: res.run,
          source: res.created ? 'created' : 'replayed',
          correlationId: res.correlationId,
        });
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        if (!isCurrentSession(session)) return;
        if (err instanceof AuditRunError) {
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
            retryKind: 'run',
          });
          return;
        }
        setView({
          kind: 'error',
          message: 'Hệ thống kiểm toán tạm thời không phản hồi. Vui lòng thử lại sau.',
          correlationId: null,
          retryKind: 'run',
        });
      }
    },
    [idempotencyKey, onSessionInvalid, recordRun, shipmentId, token]
  );

  const loadRunById = useCallback(
    async (rawId: string) => {
      setFormError(null);
      setInvalidField(null);
      setLookupError(null);
      const cleanId = rawId.trim();
      if (!isUuid(cleanId)) {
        setLookupError('Mã lần chạy kiểm toán (Run ID) phải là UUID hợp lệ.');
        setLookupInvalid(true);
        lookupInputRef.current?.focus();
        return;
      }
      setLookupInvalid(false);

      abortRef.current?.abort();
      const ctrl = new AbortController();
      abortRef.current = ctrl;
      const session = beginLedgerSession(token);
      setLookupRunId(cleanId);
      setView({ kind: 'loading', label: 'Đang tải bản ghi kiểm toán bất biến...' });

      try {
        const res = await fetchAuditRun(cleanId, ctrl.signal, token);
        if (!isCurrentSession(session)) return;
        recordRun(res.run);
        setView({
          kind: 'ready',
          run: res.run,
          source: 'loaded',
          correlationId: res.correlationId,
        });
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        if (!isCurrentSession(session)) return;
        if (err instanceof AuditRunError) {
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
            retryKind: 'lookup',
          });
          return;
        }
        setView({
          kind: 'error',
          message: 'Không thể tải lần chạy kiểm toán. Vui lòng thử lại sau.',
          correlationId: null,
          retryKind: 'lookup',
        });
      }
    },
    [onSessionInvalid, recordRun, token]
  );

  const handleLookupSubmit = useCallback(
    (e: React.FormEvent) => {
      e.preventDefault();
      void loadRunById(lookupRunId);
    },
    [loadRunById, lookupRunId]
  );

  const handlePrepareRerun = useCallback((targetShipmentId: string) => {
    setShipmentId(targetShipmentId);
    setIdempotencyKey(generateAuditIdempotencyKey());
    setFormError(null);
    setInvalidField(null);
    setRerunNotice('Đã tạo Idempotency-Key mới để chuẩn bị chạy lại kiểm toán.');
    idempotencyInputRef.current?.scrollIntoView({ block: 'nearest' });
    idempotencyInputRef.current?.focus();
  }, []);

  return (
    <div className="min-w-0 space-y-6">
      <div className="grid gap-6 lg:grid-cols-2">
        <SectionCard
          title="Chạy hoặc chạy lại kiểm toán vận đơn"
          icon={ClipboardCheck}
          description="Mỗi Idempotency-Key mới tạo một lần chạy kế tiếp gắn với lần chạy trước đó; dùng lại khóa cũ trả nguyên bản đã lưu."
        >
          <form onSubmit={handleRunSubmit} className="space-y-3" noValidate>
            <div>
              <label
                htmlFor="audit-shipment-id"
                className="block text-sm font-medium text-(--text-primary)"
              >
                Mã vận đơn (UUID)
              </label>
              <input
                ref={shipmentInputRef}
                id="audit-shipment-id"
                name="shipmentId"
                type="text"
                value={shipmentId}
                onChange={(e) => {
                  setShipmentId(e.target.value);
                  if (invalidField === 'shipmentId') setInvalidField(null);
                }}
                aria-invalid={invalidField === 'shipmentId' ? true : undefined}
                aria-describedby={
                  invalidField === 'shipmentId' ? 'audit-run-form-error' : undefined
                }
                placeholder="Dán mã vận đơn"
                className={FIELD_CLASS}
              />
            </div>
            <div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label
                  htmlFor="audit-idempotency-key"
                  className="block text-sm font-medium text-(--text-primary)"
                >
                  Idempotency-Key
                </label>
                <button
                  type="button"
                  onClick={() => {
                    setIdempotencyKey(generateAuditIdempotencyKey());
                    if (invalidField === 'idempotencyKey') setInvalidField(null);
                    setRerunNotice('Đã tạo Idempotency-Key mới.');
                  }}
                  className={SECONDARY_BUTTON_CLASS}
                >
                  <RefreshCw size={16} aria-hidden="true" />
                  Tạo khóa mới
                </button>
              </div>
              <input
                ref={idempotencyInputRef}
                id="audit-idempotency-key"
                name="idempotencyKey"
                type="text"
                value={idempotencyKey}
                onChange={(e) => {
                  setIdempotencyKey(e.target.value);
                  if (invalidField === 'idempotencyKey') setInvalidField(null);
                }}
                aria-invalid={invalidField === 'idempotencyKey' ? true : undefined}
                aria-describedby={
                  invalidField === 'idempotencyKey' ? 'audit-run-form-error' : undefined
                }
                className={`${FIELD_CLASS} font-mono text-xs`}
              />
            </div>
            {rerunNotice ? (
              <p role="status" className="text-sm font-medium text-(--status-ok-text)">
                {rerunNotice}
              </p>
            ) : null}
            {formError ? (
              <p
                id="audit-run-form-error"
                role="alert"
                className="text-sm font-medium text-(--status-risk-text)"
              >
                {formError}
              </p>
            ) : null}
            <button
              type="submit"
              disabled={view.kind === 'loading'}
              className={PRIMARY_BUTTON_CLASS}
            >
              <ClipboardCheck size={16} aria-hidden="true" />
              Chạy kiểm toán
            </button>
          </form>
        </SectionCard>

        <SectionCard
          title="Tra cứu bản ghi kiểm toán đã lưu"
          icon={FileSearch}
          description="Đọc lại nguyên trạng một lần chạy theo mã hồ sơ nếu vận đơn còn trong phạm vi truy cập."
        >
          <FilterBar
            idPrefix="audit-run-lookup"
            label="Tra cứu bản ghi kiểm toán đã lưu"
            fields={[]}
            onChange={() => undefined}
            onClear={() => undefined}
            onSubmit={handleLookupSubmit}
          >
            <div className="w-full min-w-0 space-y-3">
              <div>
                <label
                  htmlFor="lookup-audit-run-id"
                  className="block text-sm font-medium text-(--text-primary)"
                >
                  Mã lần chạy kiểm toán (Run UUID)
                </label>
                <input
                  id="lookup-audit-run-id"
                  name="runId"
                  type="text"
                  value={lookupRunId}
                  ref={lookupInputRef}
                  onChange={(e) => {
                    setLookupRunId(e.target.value);
                    setLookupInvalid(false);
                  }}
                  aria-invalid={lookupInvalid ? true : undefined}
                  aria-describedby={lookupInvalid ? 'audit-run-lookup-error' : undefined}
                  placeholder="Dán mã lần chạy"
                  className={FIELD_CLASS}
                />
              </div>
              {lookupError ? (
                <p
                  id="audit-run-lookup-error"
                  role="alert"
                  className="text-sm font-medium text-(--status-risk-text)"
                >
                  {lookupError}
                </p>
              ) : null}
              <button
                type="submit"
                disabled={view.kind === 'loading'}
                className={SECONDARY_BUTTON_CLASS}
              >
                <Search size={16} aria-hidden="true" />
                Xem bản ghi
              </button>
            </div>
          </FilterBar>
        </SectionCard>
      </div>

      {view.kind === 'idle' ? (
        <EmptyState
          icon={History}
          title="Chưa mở bản ghi kiểm toán"
          description="Chạy kiểm toán cho một vận đơn hoặc tra cứu bản ghi đã lưu."
        />
      ) : null}

      {view.kind === 'loading' ? <LoadingPanel label={view.label} /> : null}

      {view.kind === 'forbidden' ? (
        <EmptyState
          kind="forbidden"
          testId="state-forbidden"
          title="Bạn không có quyền xem nội dung này (403)"
          description="Tài khoản không có đủ quyền chạy kiểm toán và xem bảng giá hợp đồng."
          action={
            <div className="flex flex-wrap justify-center gap-2">
              {FORBIDDEN_LINKS.map(({ href, label }) => (
                <Link key={href} href={href} className={SECONDARY_BUTTON_CLASS}>
                  {label}
                </Link>
              ))}
            </div>
          }
        >
          <CorrelationId disclosure value={view.correlationId} />
        </EmptyState>
      ) : null}

      {view.kind === 'error' ? (
        <EmptyState
          kind="error"
          testId="state-error"
          title="Không thể hoàn tất yêu cầu kiểm toán"
          description={view.message}
          action={
            <button
              type="button"
              className={SECONDARY_BUTTON_CLASS}
              onClick={() => {
                if (view.retryKind === 'run') void handleRunSubmit();
                else void loadRunById(lookupRunId);
              }}
            >
              <RefreshCw size={16} aria-hidden="true" /> Thử lại
            </button>
          }
        >
          <CorrelationId disclosure value={view.correlationId} />
        </EmptyState>
      ) : null}

      {view.kind === 'ready' ? (
        <section aria-labelledby="audit-run-detail-heading" className="min-w-0 space-y-5">
          <SectionCard>
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h2
                    id="audit-run-detail-heading"
                    className="text-lg font-semibold text-(--text-primary)"
                  >
                    Lần chạy #{view.run.run_number} — {view.run.inputs.shipment.tracking_code}
                  </h2>
                  <StatusBadge
                    label={STATUS_LABELS[view.run.result.status].label}
                    tone={STATUS_LABELS[view.run.result.status].tone}
                  />
                  {view.source === 'created' ? <StatusBadge tone="brand" label="Tạo mới" /> : null}
                  {view.source === 'replayed' ? (
                    <StatusBadge tone="info" label="Phát lại theo khóa chống trùng" />
                  ) : null}
                </div>
                <p className="mt-1 text-xs tabular-nums text-(--text-secondary)">
                  Tạo lúc <time dateTime={view.run.created_at}>{view.run.created_at}</time>
                </p>
                <RecordReference>
                  <p>
                    Mã lần chạy: <code>{view.run.id}</code>
                  </p>
                  <p>
                    Mã lần chạy trước:{' '}
                    <code>{view.run.previous_run_id ?? 'Không có (lần chạy đầu tiên)'}</code>
                  </p>
                  <p>
                    Mã kiểm tra SHA-256: <code>{view.run.input_snapshot_hash}</code>
                  </p>
                </RecordReference>
                <CorrelationId disclosure value={view.correlationId} />
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {view.run.previous_run_id ? (
                  <button
                    type="button"
                    onClick={() => {
                      if (view.run.previous_run_id) {
                        void loadRunById(view.run.previous_run_id);
                      }
                    }}
                    className={SECONDARY_BUTTON_CLASS}
                  >
                    <History size={16} aria-hidden="true" />
                    Xem lần chạy trước (#{view.run.run_number - 1})
                  </button>
                ) : null}
                <button
                  type="button"
                  onClick={() => handlePrepareRerun(view.run.shipment_id)}
                  className={SECONDARY_BUTTON_CLASS}
                >
                  <RefreshCw size={16} aria-hidden="true" />
                  Chuẩn bị chạy lại với khóa mới
                </button>
              </div>
            </div>
          </SectionCard>

          {!view.run.result.authoritative ? (
            <div
              role="note"
              className="rounded-lg border border-(--status-warn-border) bg-(--status-warn-bg) px-4 py-3 text-sm text-(--text-primary)"
            >
              <strong className="font-semibold text-(--status-warn-text)">
                Kết quả mang tính tham khảo
              </strong>{' '}
              (chưa phải căn cứ đối soát chính thức): đang áp dụng quy tắc cước cơ bản từ bảng giá
              nền tảng.
            </div>
          ) : null}

          <div className="grid gap-3 md:grid-cols-3">
            <StatCard
              label="Tổng phí dự kiến"
              value={
                view.run.result.expected_total !== null
                  ? formatVnd(view.run.result.expected_total)
                  : 'Chưa xác định'
              }
              tone={view.run.result.expected_total ? 'ok' : 'neutral'}
              hint={`Cân nặng tính cước: ${formatWeight(view.run.result.weight.chargeable_g)}${view.run.result.weight.basis ? ` (${WEIGHT_BASIS_LABELS[view.run.result.weight.basis]})` : ''}`}
            />
            <StatCard
              label="Bảng giá đã chụp"
              value={view.run.rules.rate_cards.length}
              tone={view.run.rules.rate_cards.length ? 'info' : 'neutral'}
              hint={`Ngày áp dụng: ${view.run.rules.rate_date}`}
              icon={FileSearch}
            />
            <StatCard
              label="Bậc cước đã chụp"
              value={view.run.rules.tiers.length}
              tone={view.run.rules.tiers.length ? 'info' : 'neutral'}
              hint={`${view.run.rule_set === 'EXPECTED_BASE_FREIGHT' ? 'Cước cơ bản dự kiến' : view.run.rule_set} · phiên bản ${view.run.rule_version}`}
              icon={Clock}
            />
          </div>

          {view.run.result.reasons.length > 0 ? (
            <div className="rounded-lg border border-(--status-warn-border) bg-(--status-warn-bg) p-4">
              <h3 className="text-sm font-semibold text-(--status-warn-text)">
                Lý do chưa tính đủ phí
              </h3>
              <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-(--text-primary)">
                {view.run.result.reasons.map((reason) => (
                  <li key={reason}>{displayLabel(REASON_LABELS, reason)}</li>
                ))}
              </ul>
            </div>
          ) : null}

          <div className="grid gap-4 lg:grid-cols-2">
            <SectionCard title="Dữ liệu đầu vào đã chụp">
              <dl className="mt-3 space-y-2 text-sm">
                <div className="flex flex-wrap justify-between gap-2">
                  <dt className="text-(--text-secondary)">Hãng vận chuyển</dt>
                  <dd className="font-medium text-(--text-primary)">
                    {displayLabel(CARRIER_LABEL, view.run.inputs.shipment.carrier_code)}
                  </dd>
                </div>
                <div className="flex flex-wrap justify-between gap-2">
                  <dt className="text-(--text-secondary)">Tuyến vận chuyển</dt>
                  <dd className="font-medium text-(--text-primary)">
                    {view.run.inputs.route_type
                      ? ROUTE_LABELS[view.run.inputs.route_type]
                      : 'Chưa xác định'}
                  </dd>
                </div>
                <div className="flex flex-wrap justify-between gap-2">
                  <dt className="text-(--text-secondary)">Tỉnh gửi → Tỉnh nhận</dt>
                  <dd className="font-medium text-(--text-primary)">
                    {view.run.inputs.origin.province ?? '—'} →{' '}
                    {view.run.inputs.destination.province ?? '—'}
                  </dd>
                </div>
                <div className="flex flex-wrap justify-between gap-2">
                  <dt className="text-(--text-secondary)">Cân nặng khai báo / HVC tính</dt>
                  <dd className="font-medium text-(--text-primary)">
                    {formatWeight(view.run.inputs.shipment.declared_weight_g)} /{' '}
                    {formatWeight(view.run.inputs.shipment.charged_weight_g)}
                  </dd>
                </div>
                <div className="flex flex-wrap justify-between gap-2">
                  <dt className="text-(--text-secondary)">Kích thước</dt>
                  <dd className="font-medium text-(--text-primary)">
                    {formatDimensions(view.run.inputs.shipment.dimensions)}
                  </dd>
                </div>
              </dl>
            </SectionCard>

            <SectionCard title="Thành phần phí và phạm vi chưa phủ">
              {view.run.result.components.length > 0 ? (
                <ul className="mt-3 space-y-2 text-sm">
                  {view.run.result.components.map((comp) => (
                    <li
                      key={comp.code}
                      className="flex items-center justify-between gap-2 rounded-md border border-(--border-subtle) bg-(--bg-subtle) px-3 py-2"
                    >
                      <span
                        className="min-w-0 clamp-2 font-medium"
                        title={displayLabel(FEE_LABELS, comp.code)}
                      >
                        {displayLabel(FEE_LABELS, comp.code)}
                      </span>
                      <span className="shrink-0 text-right tabular-nums font-semibold">
                        {formatVnd(comp.amount)}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="mt-3 text-sm text-(--text-secondary)">
                  Không có thành phần phí nào được tính.
                </p>
              )}
              {view.run.result.uncovered_components.length > 0 ? (
                <p className="mt-3 text-xs text-(--text-secondary)">
                  Chưa bao phủ trong quy tắc v1:{' '}
                  {view.run.result.uncovered_components
                    .map((code) => displayLabel(FEE_LABELS, code))
                    .join(', ')}
                </p>
              ) : null}
            </SectionCard>
          </div>

          <SectionCard title="Bảng giá áp dụng đã chụp">
            {view.run.rules.rate_cards.length > 0 ? (
              <ul className="mt-3 space-y-2 text-sm">
                {view.run.rules.rate_cards.map((card) => (
                  <li
                    key={`${card.id}-v${card.version}`}
                    className="rounded-md border border-(--border-subtle) bg-(--bg-subtle) p-3"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <RecordReference summary="Mã bảng giá">
                        <code>{card.id}</code>
                      </RecordReference>
                      <StatusBadge tone="info" label={`Phiên bản v${card.version}`} />
                    </div>
                    <p className="mt-1 text-xs text-(--text-secondary)">
                      Hiệu lực:{' '}
                      <span className="font-mono text-(--text-primary)">{card.effective_from}</span>{' '}
                      →{' '}
                      <span className="font-mono text-(--text-primary)">
                        {card.effective_to ?? 'Không giới hạn'}
                      </span>{' '}
                      · Hệ số quy đổi thể tích:{' '}
                      <span className="font-mono text-(--text-primary)">
                        {card.volumetric_divisor.toLocaleString('vi-VN')}
                      </span>
                    </p>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-2 text-sm text-(--text-secondary)">
                Không có bảng giá hiệu lực nào được chụp cho ngày áp dụng này.
              </p>
            )}
          </SectionCard>

          {view.run.rules.tiers.length > 0 ? (
            <div
              aria-label="Bậc cước đã chụp"
              className={`overflow-x-auto rounded-lg bg-(--bg-card) ${FOCUS_RING}`}
              role="region"
              tabIndex={0}
            >
              <table
                role="table"
                className="modern-table block w-full text-sm sm:table sm:table-fixed"
              >
                <caption className="sr-only">
                  Danh sách bậc cước đã chụp trong lần chạy kiểm toán
                </caption>
                <thead role="rowgroup" className="sr-only sm:not-sr-only sm:table-header-group">
                  <tr role="row">
                    <th role="columnheader" scope="col">
                      Từ (g)
                    </th>
                    <th role="columnheader" scope="col">
                      Đến (g)
                    </th>
                    <th role="columnheader" scope="col" className="text-right">
                      Cước cơ bản
                    </th>
                    <th role="columnheader" scope="col" className="text-right">
                      Phí bước nhảy
                    </th>
                    <th role="columnheader" scope="col">
                      Bước cân (g)
                    </th>
                  </tr>
                </thead>
                <tbody
                  role="rowgroup"
                  className="block divide-y divide-(--border-subtle) sm:table-row-group"
                >
                  {view.run.rules.tiers.map((tier, idx) => (
                    <tr
                      role="row"
                      key={`${tier.weight_from_g}-${tier.weight_to_g}-${idx}`}
                      className="grid grid-cols-2 gap-2 p-3 sm:table-row"
                    >
                      {[
                        { label: 'Từ (g)', value: String(tier.weight_from_g) },
                        { label: 'Đến (g)', value: String(tier.weight_to_g) },
                        { label: 'Cước cơ bản', value: formatVnd(tier.base_fee), money: true },
                        { label: 'Phí bước nhảy', value: formatVnd(tier.step_fee), money: true },
                        { label: 'Bước cân (g)', value: String(tier.step_weight_g) },
                      ].map(({ label, value, money }) => (
                        <td
                          role="cell"
                          key={label}
                          className={`min-w-0 tabular-nums ${money ? 'text-right' : ''}`}
                        >
                          <span
                            aria-hidden="true"
                            className="block truncate text-meta text-(--text-secondary) sm:hidden"
                          >
                            {label}
                          </span>
                          <span className="block truncate" title={value}>
                            {value}
                          </span>
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
        </section>
      ) : null}

      {history.length > 0 ? (
        <SectionCard title="Lịch sử lần chạy trong phiên này" icon={History}>
          <ul className="mt-3 divide-y divide-(--border-subtle) text-sm">
            {history.map((item) => (
              <li
                key={item.id}
                className="flex flex-wrap items-center justify-between gap-2 py-2.5"
              >
                <div>
                  <span className="font-semibold text-(--text-primary)">
                    #{item.run_number} · {item.inputs.shipment.tracking_code}
                  </span>{' '}
                  <span className="whitespace-nowrap text-(--text-secondary)">
                    —{' '}
                    {item.result.expected_total !== null
                      ? formatVnd(item.result.expected_total)
                      : STATUS_LABELS[item.result.status].label}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    void loadRunById(item.id);
                  }}
                  className={SECONDARY_BUTTON_CLASS}
                >
                  <History size={16} aria-hidden="true" />
                  Đọc lại từ máy chủ
                </button>
              </li>
            ))}
          </ul>
        </SectionCard>
      ) : null}
    </div>
  );
}

export function AuditRunsPanel() {
  return (
    <SessionScreen
      title="Lần chạy kiểm toán bất biến"
      headerIcon={ClipboardCheck}
      discloseReference
      intro="Chụp nguyên trạng dữ liệu vận đơn, bảng giá áp dụng và kết quả kiểm toán phí dự kiến."
    >
      {(token, onSessionInvalid) => (
        <AuditRunsContent token={token} onSessionInvalid={onSessionInvalid} />
      )}
    </SessionScreen>
  );
}
