'use client';

import type { AuditRun } from '@shipde/contracts';
import { useCallback, useRef, useState } from 'react';
import {
  CorrelationId,
  ErrorPanel,
  ForbiddenPanel,
  LoadingPanel,
} from '@/components/notifications/StatePanels';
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

const STATUS_LABELS: Record<AuditRun['result']['status'], { label: string; className: string }> = {
  CALCULATED: {
    label: 'Đã tính phí dự kiến',
    className: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  },
  DATA_INCOMPLETE: {
    label: 'Thiếu dữ liệu',
    className: 'bg-amber-50 text-amber-800 border-amber-200',
  },
  NO_RATE: {
    label: 'Chưa có biểu phí',
    className: 'bg-slate-100 text-slate-700 border-slate-300',
  },
  RATE_AMBIGUOUS: {
    label: 'Biểu phí chồng lấn',
    className: 'bg-rose-50 text-rose-800 border-rose-200',
  },
};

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
  const [view, setView] = useState<ViewState>({ kind: 'idle' });
  const [history, setHistory] = useState<AuditRun[]>([]);

  const abortRef = useRef<AbortController | null>(null);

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

      const validated = validateCreateAuditRunArgs(shipmentId, idempotencyKey);
      if ('error' in validated) {
        setFormError(validated.error);
        return;
      }

      abortRef.current?.abort();
      const ctrl = new AbortController();
      abortRef.current = ctrl;
      const session = beginLedgerSession(token);
      setView({ kind: 'loading', label: 'Đang chạy kiểm toán bất biến cho vận đơn...' });

      try {
        const res = await createShipmentAuditRun(
          validated.shipmentId,
          validated.idempotencyKey,
          ctrl.signal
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
      setLookupError(null);
      const cleanId = rawId.trim();
      if (!isUuid(cleanId)) {
        setLookupError('Mã lần chạy kiểm toán (Run ID) phải là UUID hợp lệ.');
        return;
      }

      abortRef.current?.abort();
      const ctrl = new AbortController();
      abortRef.current = ctrl;
      const session = beginLedgerSession(token);
      setLookupRunId(cleanId);
      setView({ kind: 'loading', label: 'Đang tải bản ghi kiểm toán bất biến...' });

      try {
        const res = await fetchAuditRun(cleanId, ctrl.signal);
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
  }, []);

  return (
    <div className="space-y-6">
      <div className="grid gap-6 lg:grid-cols-2">
        <section
          aria-labelledby="create-audit-run-heading"
          className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs"
        >
          <h2 id="create-audit-run-heading" className="text-base font-semibold text-slate-900">
            Chạy hoặc chạy lại kiểm toán vận đơn
          </h2>
          <p className="mt-1 text-sm text-slate-600">
            Mỗi Idempotency-Key mới tạo một lần chạy kế tiếp gắn với lần chạy trước đó; dùng lại
            khóa cũ trả nguyên bản đã lưu.
          </p>
          <form onSubmit={handleRunSubmit} className="mt-4 space-y-3" noValidate>
            <div>
              <label
                htmlFor="audit-shipment-id"
                className="block text-sm font-medium text-slate-700"
              >
                Mã vận đơn (UUID)
              </label>
              <input
                id="audit-shipment-id"
                name="shipmentId"
                type="text"
                value={shipmentId}
                onChange={(e) => setShipmentId(e.target.value)}
                placeholder="Ví dụ: 11111111-1111-4111-8111-111111111111"
                className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-slate-900 focus:outline-none"
              />
            </div>
            <div>
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="audit-idempotency-key"
                  className="block text-sm font-medium text-slate-700"
                >
                  Idempotency-Key
                </label>
                <button
                  type="button"
                  onClick={() => setIdempotencyKey(generateAuditIdempotencyKey())}
                  className="text-xs font-medium text-sky-700 underline hover:text-sky-900"
                >
                  Tạo khóa mới
                </button>
              </div>
              <input
                id="audit-idempotency-key"
                name="idempotencyKey"
                type="text"
                value={idempotencyKey}
                onChange={(e) => setIdempotencyKey(e.target.value)}
                className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
              />
            </div>
            {formError ? (
              <p role="alert" className="text-sm font-medium text-rose-700">
                {formError}
              </p>
            ) : null}
            <button
              type="submit"
              disabled={view.kind === 'loading'}
              className="inline-flex items-center justify-center rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
            >
              Chạy kiểm toán
            </button>
          </form>
        </section>

        <section
          aria-labelledby="lookup-audit-run-heading"
          className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs"
        >
          <h2 id="lookup-audit-run-heading" className="text-base font-semibold text-slate-900">
            Tra cứu bản ghi kiểm toán đã lưu
          </h2>
          <p className="mt-1 text-sm text-slate-600">
            Đọc lại nguyên trạng một lần chạy bất biến theo mã Run ID (chỉ xem được khi vận đơn còn
            trong phạm vi truy cập).
          </p>
          <form onSubmit={handleLookupSubmit} className="mt-4 space-y-3" noValidate>
            <div>
              <label
                htmlFor="lookup-audit-run-id"
                className="block text-sm font-medium text-slate-700"
              >
                Mã lần chạy kiểm toán (Run UUID)
              </label>
              <input
                id="lookup-audit-run-id"
                name="runId"
                type="text"
                value={lookupRunId}
                onChange={(e) => setLookupRunId(e.target.value)}
                placeholder="Ví dụ: 22222222-2222-4222-8222-222222222222"
                className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-slate-900 focus:outline-none"
              />
            </div>
            {lookupError ? (
              <p role="alert" className="text-sm font-medium text-rose-700">
                {lookupError}
              </p>
            ) : null}
            <button
              type="submit"
              disabled={view.kind === 'loading'}
              className="inline-flex items-center justify-center rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-900 hover:bg-slate-50 disabled:opacity-50"
            >
              Xem bản ghi
            </button>
          </form>
        </section>
      </div>

      {view.kind === 'loading' ? <LoadingPanel label={view.label} /> : null}

      {view.kind === 'forbidden' ? (
        <ForbiddenPanel
          message="Tài khoản không có đủ quyền chạy kiểm toán và xem bảng giá hợp đồng."
          correlationId={view.correlationId}
          links={FORBIDDEN_LINKS}
        />
      ) : null}

      {view.kind === 'error' ? (
        <ErrorPanel
          title="Không thể hoàn tất yêu cầu kiểm toán"
          error={{ message: view.message, correlationId: view.correlationId }}
          onRetry={
            view.retryKind === 'run'
              ? () => {
                  void handleRunSubmit();
                }
              : () => {
                  void loadRunById(lookupRunId);
                }
          }
        />
      ) : null}

      {view.kind === 'ready' ? (
        <section
          aria-labelledby="audit-run-detail-heading"
          className="space-y-5 rounded-xl border border-slate-200 bg-white p-5 shadow-xs"
        >
          <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-200 pb-4">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 id="audit-run-detail-heading" className="text-lg font-semibold text-slate-900">
                  Lần chạy #{view.run.run_number} — {view.run.inputs.shipment.tracking_code}
                </h2>
                <span
                  className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium ${STATUS_LABELS[view.run.result.status].className}`}
                >
                  {STATUS_LABELS[view.run.result.status].label}
                </span>
                {view.source === 'created' ? (
                  <span className="inline-flex items-center rounded-full border border-sky-200 bg-sky-50 px-2.5 py-0.5 text-xs font-medium text-sky-800">
                    Tạo mới (201)
                  </span>
                ) : null}
                {view.source === 'replayed' ? (
                  <span className="inline-flex items-center rounded-full border border-indigo-200 bg-indigo-50 px-2.5 py-0.5 text-xs font-medium text-indigo-800">
                    Phát lại theo khóa chống trùng (200)
                  </span>
                ) : null}
              </div>
              <p className="mt-1 text-xs text-slate-600">
                Run ID: <span className="font-mono text-slate-800">{view.run.id}</span> · Tạo lúc{' '}
                <span className="font-mono text-slate-800">{view.run.created_at}</span>
              </p>
              <div className="mt-1">
                <CorrelationId value={view.correlationId} />
              </div>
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
                  className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50"
                >
                  Xem lần chạy trước (#{view.run.run_number - 1})
                </button>
              ) : null}
              <button
                type="button"
                onClick={() => handlePrepareRerun(view.run.shipment_id)}
                className="rounded-lg border border-slate-900 bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800"
              >
                Chuẩn bị chạy lại với khóa mới
              </button>
            </div>
          </div>

          {!view.run.result.authoritative ? (
            <div
              role="note"
              className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900"
            >
              Kết quả mang tính tham khảo (chưa phải căn cứ đối soát chính thức — BR-RATE-02): đang
              áp dụng quy tắc cước cơ bản từ bảng giá nền tảng.
            </div>
          ) : null}

          <div className="grid gap-4 md:grid-cols-3">
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-4">
              <p className="text-xs font-medium text-slate-600">Tổng phí dự kiến</p>
              <p className="mt-1 text-xl font-semibold text-slate-900">
                {view.run.result.expected_total !== null
                  ? formatVnd(view.run.result.expected_total)
                  : 'Chưa xác định'}
              </p>
              <p className="mt-1 text-xs text-slate-600">
                Cân nặng tính cước: {formatWeight(view.run.result.weight.chargeable_g)}
                {view.run.result.weight.basis
                  ? ` (${WEIGHT_BASIS_LABELS[view.run.result.weight.basis]})`
                  : ''}
              </p>
            </div>

            <div className="rounded-lg border border-slate-200 bg-slate-50 p-4">
              <p className="text-xs font-medium text-slate-600">Bộ quy tắc & ngày bảng giá</p>
              <p className="mt-1 text-sm font-semibold text-slate-900">
                {view.run.rule_set} v{view.run.rule_version}
              </p>
              <p className="mt-1 text-xs text-slate-600">
                Ngày áp dụng: <span className="font-mono">{view.run.rules.rate_date}</span> ·{' '}
                {view.run.rules.rate_cards.length} bảng giá · {view.run.rules.tiers.length} bậc cước
              </p>
            </div>

            <div className="rounded-lg border border-slate-200 bg-slate-50 p-4">
              <p className="text-xs font-medium text-slate-600">Băm ảnh chụp (SHA-256)</p>
              <p className="mt-1 break-all font-mono text-xs text-slate-800">
                {view.run.input_snapshot_hash}
              </p>
              <p className="mt-1 text-xs text-slate-600">
                Lần chạy trước:{' '}
                <span className="font-mono">
                  {view.run.previous_run_id ?? 'Không có (lần chạy đầu tiên)'}
                </span>
              </p>
            </div>
          </div>

          {view.run.result.reasons.length > 0 ? (
            <div className="rounded-lg border border-amber-200 bg-amber-50 p-4">
              <h3 className="text-sm font-semibold text-amber-900">Lý do chưa tính đủ phí</h3>
              <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-amber-900">
                {view.run.result.reasons.map((reason) => (
                  <li key={reason}>
                    {REASON_LABELS[reason]} (<span className="font-mono text-xs">{reason}</span>)
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          <div className="grid gap-4 lg:grid-cols-2">
            <div className="rounded-lg border border-slate-200 p-4">
              <h3 className="text-sm font-semibold text-slate-900">Ảnh chụp đầu vào (Inputs)</h3>
              <dl className="mt-3 space-y-2 text-sm">
                <div className="flex justify-between gap-2">
                  <dt className="text-slate-600">Hãng vận chuyển</dt>
                  <dd className="font-medium text-slate-900">
                    {view.run.inputs.shipment.carrier_code}
                  </dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt className="text-slate-600">Tuyến vận chuyển</dt>
                  <dd className="font-medium text-slate-900">
                    {view.run.inputs.route_type
                      ? ROUTE_LABELS[view.run.inputs.route_type]
                      : 'Chưa xác định'}
                  </dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt className="text-slate-600">Tỉnh gửi → Tỉnh nhận</dt>
                  <dd className="font-medium text-slate-900">
                    {view.run.inputs.origin.province ?? '—'} →{' '}
                    {view.run.inputs.destination.province ?? '—'}
                  </dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt className="text-slate-600">Cân nặng khai báo / HVC tính</dt>
                  <dd className="font-medium text-slate-900">
                    {formatWeight(view.run.inputs.shipment.declared_weight_g)} /{' '}
                    {formatWeight(view.run.inputs.shipment.charged_weight_g)}
                  </dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt className="text-slate-600">Kích thước</dt>
                  <dd className="font-medium text-slate-900">
                    {formatDimensions(view.run.inputs.shipment.dimensions)}
                  </dd>
                </div>
              </dl>
            </div>

            <div className="rounded-lg border border-slate-200 p-4">
              <h3 className="text-sm font-semibold text-slate-900">
                Thành phần phí & phạm vi chưa phủ
              </h3>
              {view.run.result.components.length > 0 ? (
                <ul className="mt-3 space-y-2 text-sm">
                  {view.run.result.components.map((comp) => (
                    <li
                      key={comp.code}
                      className="flex items-center justify-between rounded-md bg-slate-50 px-3 py-2"
                    >
                      <span className="font-medium text-slate-800">{comp.code}</span>
                      <span className="font-semibold text-slate-900">{formatVnd(comp.amount)}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="mt-3 text-sm text-slate-600">
                  Không có thành phần phí nào được tính.
                </p>
              )}
              {view.run.result.uncovered_components.length > 0 ? (
                <p className="mt-3 text-xs text-slate-600">
                  Chưa bao phủ trong quy tắc v1:{' '}
                  <span className="font-mono">
                    {view.run.result.uncovered_components.join(', ')}
                  </span>
                </p>
              ) : null}
            </div>
          </div>

          {view.run.rules.tiers.length > 0 ? (
            <div className="overflow-x-auto rounded-lg border border-slate-200">
              <table className="min-w-full divide-y divide-slate-200 text-sm">
                <thead className="bg-slate-50 text-left text-xs font-semibold text-slate-600">
                  <tr>
                    <th className="px-3 py-2">Từ (g)</th>
                    <th className="px-3 py-2">Đến (g)</th>
                    <th className="px-3 py-2">Cước cơ bản</th>
                    <th className="px-3 py-2">Phí bước nhảy</th>
                    <th className="px-3 py-2">Bước cân (g)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 bg-white">
                  {view.run.rules.tiers.map((tier, idx) => (
                    <tr key={`${tier.weight_from_g}-${tier.weight_to_g}-${idx}`}>
                      <td className="px-3 py-2 font-mono text-xs">{tier.weight_from_g}</td>
                      <td className="px-3 py-2 font-mono text-xs">{tier.weight_to_g}</td>
                      <td className="px-3 py-2">{formatVnd(tier.base_fee)}</td>
                      <td className="px-3 py-2">{formatVnd(tier.step_fee)}</td>
                      <td className="px-3 py-2 font-mono text-xs">{tier.step_weight_g}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
        </section>
      ) : null}

      {history.length > 0 ? (
        <section
          aria-labelledby="recent-audit-runs-heading"
          className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs"
        >
          <h2 id="recent-audit-runs-heading" className="text-base font-semibold text-slate-900">
            Lịch sử lần chạy trong phiên này
          </h2>
          <ul className="mt-3 divide-y divide-slate-200 text-sm">
            {history.map((item) => (
              <li key={item.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <div>
                  <span className="font-semibold text-slate-900">
                    #{item.run_number} · {item.inputs.shipment.tracking_code}
                  </span>{' '}
                  <span className="text-slate-600">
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
                  className="text-xs font-medium text-sky-700 underline hover:text-sky-900"
                >
                  Đọc lại từ máy chủ
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}

export function AuditRunsPanel() {
  return (
    <SessionScreen
      title="Lần chạy kiểm toán bất biến"
      intro="Chụp nguyên trạng dữ liệu vận đơn, bảng giá áp dụng và kết quả kiểm toán phí dự kiến (SCR-AUD-01)."
    >
      {(token, onSessionInvalid) => (
        <AuditRunsContent token={token} onSessionInvalid={onSessionInvalid} />
      )}
    </SessionScreen>
  );
}
