'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { AlertTriangle, CheckCircle2, Compass, Play, ShieldAlert } from 'lucide-react';
import { CorrelationId, ForbiddenPanel } from '@/components/notifications/StatePanels';
import {
  type CapabilityOff,
  CapabilityOffPanel,
} from '@/features/shop-entitlements/capability-off';
import { SessionScreen, type SessionInvalid } from '@/features/cod-ledger/SessionScreen';
import { beginLedgerSession, isCurrentSession } from '@/features/cod-ledger/session-end';
import { formatVnd } from '@/features/finding-cases/case-labels';
import {
  type ComparedRoutingOption,
  DECISION_SOURCE_LABELS,
  ROUTING_STRATEGIES,
  type RoutingDecisionData,
  type RoutingDecisionDraft,
  type RoutingDecisionRequestPayload,
  runRoutingDecision,
  STRATEGY_LABELS,
  type StrategyChoice,
  validateRoutingDecisionDraft,
} from './routing-decision-api';

const BUTTON = 'inline-flex h-10 items-center gap-2 rounded-md px-4';

type DraftField = keyof RoutingDecisionDraft;

/** Input ids of the draft fields the form renders (dimensions are not on this form). */
const FIELD_IDS: Partial<Record<DraftField, string>> = {
  originProvince: 'rd-orig-prov',
  originDistrict: 'rd-orig-dist',
  originWard: 'rd-orig-ward',
  destProvince: 'rd-dest-prov',
  destDistrict: 'rd-dest-dist',
  destWard: 'rd-dest-ward',
  weightGram: 'rd-weight',
  declaredValueVnd: 'rd-declared',
  codAmountVnd: 'rd-cod',
  overrideAccountId: 'rd-ov-account',
  overrideServiceCode: 'rd-ov-service',
};
const ERROR_ID = 'rd-form-error';

function initialDraft(): RoutingDecisionDraft {
  return {
    originProvince: 'HCM',
    originDistrict: 'Q1',
    originWard: 'BN',
    destProvince: 'HN',
    destDistrict: 'CG',
    destWard: 'DV',
    weightGram: '1000',
    declaredValueVnd: '500000',
    codAmountVnd: '500000',
    lengthCm: '',
    widthCm: '',
    heightCm: '',
    strategyChoice: 'SHOP_AUTO',
    overrideAccountId: '',
    overrideServiceCode: '',
  };
}

function formatSla(sla: ComparedRoutingOption['sla_days']): string {
  if (!sla) return 'Không công bố SLA';
  return sla.min_days === sla.max_days
    ? `${sla.max_days} ngày`
    : `${sla.min_days}–${sla.max_days} ngày`;
}

function RoutingDecisionContent({
  token,
  onSessionInvalid,
}: {
  token: string;
  onSessionInvalid: SessionInvalid;
}) {
  const [draft, setDraft] = useState<RoutingDecisionDraft>(initialDraft);
  const [validationErrors, setValidationErrors] = useState<string[]>([]);
  const [invalid, setInvalid] = useState<DraftField[]>([]);
  const [busy, setBusy] = useState(false);
  const [forbiddenCorr, setForbiddenCorr] = useState<string | null | undefined>(undefined);
  const [disabledCorr, setDisabledCorr] = useState<string | null | undefined>(undefined);
  const [capabilityOff, setCapabilityOff] = useState<{
    capability: CapabilityOff;
    correlationId: string | null;
  } | null>(null);
  const [errorBanner, setErrorBanner] = useState<{
    message: string;
    correlationId: string | null;
  } | null>(null);
  const [lastPayload, setLastPayload] = useState<RoutingDecisionRequestPayload | null>(null);
  const [result, setResult] = useState<{
    data: RoutingDecisionData;
    correlationId: string | null;
  } | null>(null);

  const executeDecision = (payload: RoutingDecisionRequestPayload) => {
    setBusy(true);
    setErrorBanner(null);
    setDisabledCorr(undefined);
    setLastPayload(payload);
    const session = beginLedgerSession(token);

    runRoutingDecision(token, payload)
      .then((res) => {
        if (!isCurrentSession(session)) return;
        setBusy(false);
        if (res.kind === 'unauthorized') {
          onSessionInvalid(session, res.correlationId);
          return;
        }
        if (res.kind === 'forbidden') {
          setForbiddenCorr(res.correlationId);
          return;
        }
        if (res.kind === 'capability_off') {
          setCapabilityOff({ capability: res.capability, correlationId: res.correlationId });
          return;
        }
        if (res.kind === 'auto_routing_disabled') {
          setDisabledCorr(res.correlationId);
          return;
        }
        if (res.kind === 'validation') {
          setErrorBanner({
            message:
              'Máy chủ từ chối dữ liệu tuyến/kiện hàng chưa hợp lệ. Không có đơn nào được tạo.',
            correlationId: res.correlationId,
          });
          return;
        }
        if (res.kind === 'ok') {
          setResult({ data: res.data, correlationId: res.correlationId });
          return;
        }
        setErrorBanner({
          message: 'Không thể lấy quyết định chọn tuyến từ máy chủ. Vui lòng thử lại.',
          correlationId: res.correlationId,
        });
      })
      .catch(() => {
        if (!isCurrentSession(session)) return;
        setBusy(false);
        setErrorBanner({
          message: 'Không kết nối được tới máy chủ chọn tuyến.',
          correlationId: null,
        });
      });
  };

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const check = validateRoutingDecisionDraft(draft);
    if (!check.ok) {
      setValidationErrors(check.errors);
      setInvalid(check.fields);
      const first = check.fields.find((key) => key in FIELD_IDS);
      if (first) document.getElementById(FIELD_IDS[first] ?? '')?.focus();
      return;
    }
    setValidationErrors([]);
    setInvalid([]);
    executeDecision(check.payload);
  };

  const edit = (key: DraftField, value: string) => {
    setDraft((p) => ({ ...p, [key]: value }));
    setInvalid((keys) => keys.filter((k) => k !== key));
  };
  const markProps = (key: DraftField) =>
    invalid.includes(key) ? ({ 'aria-invalid': true, 'aria-describedby': ERROR_ID } as const) : {};

  const handleInlineOverride = (option: ComparedRoutingOption) => {
    if (busy || !lastPayload) return;
    setDraft((prev) => ({
      ...prev,
      overrideAccountId: option.carrier_account_id,
      overrideServiceCode: option.service_code,
    }));
    executeDecision({
      ...lastPayload,
      override: {
        carrier_account_id: option.carrier_account_id,
        service_code: option.service_code,
      },
    });
  };

  if (capabilityOff) {
    return (
      <CapabilityOffPanel
        capability={capabilityOff.capability}
        correlationId={capabilityOff.correlationId}
        links={[{ href: '/settings/routing-policy', label: 'Về cấu hình tự động chọn hãng' }]}
      />
    );
  }

  if (forbiddenCorr !== undefined) {
    return (
      <ForbiddenPanel
        message="Vai trò của bạn cần quyền shipment:quote_carrier trong phiên làm việc của cửa hàng để chạy chọn hãng tự động."
        correlationId={forbiddenCorr}
        links={[{ href: '/settings/routing-policy', label: 'Về cấu hình tự động chọn hãng' }]}
      />
    );
  }

  return (
    <div className="space-y-6">
      <section
        aria-label="Thông số kiện hàng và chính sách chọn tuyến"
        className="modern-card space-y-4 p-5"
      >
        <header className="flex flex-wrap items-center justify-between gap-2">
          <div className="space-y-1">
            <h2 className="flex items-center gap-2 text-lg font-semibold">
              <Compass aria-hidden="true" className="h-5 w-5" />
              Chạy mô phỏng quyết định chọn hãng &amp; chuỗi dự phòng
            </h2>
            <p className="text-sm text-(--text-secondary)">
              Thao tác chỉ đọc (không tạo vận đơn, không ghi nhận sổ cái). Tự động chỉ xét tuyến
              AVAILABLE còn hạn (BR-AVL-03).
            </p>
          </div>
          <Link href="/settings/routing-policy" className={`btn-secondary ${BUTTON}`}>
            Cấu hình chính sách shop
          </Link>
        </header>

        <form
          onSubmit={handleSubmit}
          aria-label="Biểu mẫu chạy quyết định chọn hãng"
          className="space-y-4"
        >
          <div className="grid gap-3 md:grid-cols-3">
            <div className="space-y-1">
              <label htmlFor="rd-orig-prov" className="block text-xs font-medium">
                Tỉnh lấy hàng
              </label>
              <input
                id="rd-orig-prov"
                type="text"
                value={draft.originProvince}
                onChange={(e) => edit('originProvince', e.target.value)}
                {...markProps('originProvince')}
                className="w-full rounded-md border border-(--border-subtle) bg-(--bg-surface) px-3 py-2 text-sm"
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="rd-orig-dist" className="block text-xs font-medium">
                Quận/Huyện lấy hàng
              </label>
              <input
                id="rd-orig-dist"
                type="text"
                value={draft.originDistrict}
                onChange={(e) => edit('originDistrict', e.target.value)}
                {...markProps('originDistrict')}
                className="w-full rounded-md border border-(--border-subtle) bg-(--bg-surface) px-3 py-2 text-sm"
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="rd-orig-ward" className="block text-xs font-medium">
                Phường/Xã lấy hàng
              </label>
              <input
                id="rd-orig-ward"
                type="text"
                value={draft.originWard}
                onChange={(e) => edit('originWard', e.target.value)}
                {...markProps('originWard')}
                className="w-full rounded-md border border-(--border-subtle) bg-(--bg-surface) px-3 py-2 text-sm"
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="rd-dest-prov" className="block text-xs font-medium">
                Tỉnh giao hàng
              </label>
              <input
                id="rd-dest-prov"
                type="text"
                value={draft.destProvince}
                onChange={(e) => edit('destProvince', e.target.value)}
                {...markProps('destProvince')}
                className="w-full rounded-md border border-(--border-subtle) bg-(--bg-surface) px-3 py-2 text-sm"
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="rd-dest-dist" className="block text-xs font-medium">
                Quận/Huyện giao hàng
              </label>
              <input
                id="rd-dest-dist"
                type="text"
                value={draft.destDistrict}
                onChange={(e) => edit('destDistrict', e.target.value)}
                {...markProps('destDistrict')}
                className="w-full rounded-md border border-(--border-subtle) bg-(--bg-surface) px-3 py-2 text-sm"
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="rd-dest-ward" className="block text-xs font-medium">
                Phường/Xã giao hàng
              </label>
              <input
                id="rd-dest-ward"
                type="text"
                value={draft.destWard}
                onChange={(e) => edit('destWard', e.target.value)}
                {...markProps('destWard')}
                className="w-full rounded-md border border-(--border-subtle) bg-(--bg-surface) px-3 py-2 text-sm"
              />
            </div>
          </div>

          <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-4">
            <div className="space-y-1">
              <label htmlFor="rd-weight" className="block text-xs font-medium">
                Cân nặng (g)
              </label>
              <input
                id="rd-weight"
                type="text"
                inputMode="numeric"
                value={draft.weightGram}
                onChange={(e) => edit('weightGram', e.target.value)}
                {...markProps('weightGram')}
                className="w-full rounded-md border border-(--border-subtle) bg-(--bg-surface) px-3 py-2 text-sm tabular-nums"
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="rd-declared" className="block text-xs font-medium">
                Giá trị khai giá (VND)
              </label>
              <input
                id="rd-declared"
                type="text"
                inputMode="numeric"
                value={draft.declaredValueVnd}
                onChange={(e) => edit('declaredValueVnd', e.target.value)}
                {...markProps('declaredValueVnd')}
                className="w-full rounded-md border border-(--border-subtle) bg-(--bg-surface) px-3 py-2 text-sm tabular-nums"
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="rd-cod" className="block text-xs font-medium">
                Tiền thu hộ COD (VND)
              </label>
              <input
                id="rd-cod"
                type="text"
                inputMode="numeric"
                value={draft.codAmountVnd}
                onChange={(e) => edit('codAmountVnd', e.target.value)}
                {...markProps('codAmountVnd')}
                className="w-full rounded-md border border-(--border-subtle) bg-(--bg-surface) px-3 py-2 text-sm tabular-nums"
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="rd-strategy" className="block text-xs font-medium">
                Chiến lược định tuyến
              </label>
              <select
                id="rd-strategy"
                value={draft.strategyChoice}
                onChange={(e) =>
                  setDraft((p) => ({ ...p, strategyChoice: e.target.value as StrategyChoice }))
                }
                className="w-full rounded-md border border-(--border-subtle) bg-(--bg-surface) px-3 py-2 text-sm"
              >
                <option value="SHOP_AUTO">Dùng chính sách tự động của shop (D9)</option>
                {ROUTING_STRATEGIES.map((s) => (
                  <option key={s} value={s}>
                    {STRATEGY_LABELS[s]}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid gap-3 md:grid-cols-2">
            <div className="space-y-1">
              <label htmlFor="rd-ov-account" className="block text-xs font-medium">
                Ghi đè mã tài khoản hãng (UUID, tùy chọn)
              </label>
              <input
                id="rd-ov-account"
                type="text"
                value={draft.overrideAccountId}
                onChange={(e) => edit('overrideAccountId', e.target.value)}
                {...markProps('overrideAccountId')}
                placeholder="Để trống để chọn theo chính sách"
                className="w-full rounded-md border border-(--border-subtle) bg-(--bg-surface) px-3 py-2 font-mono text-sm"
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="rd-ov-service" className="block text-xs font-medium">
                Ghi đè mã dịch vụ (tùy chọn)
              </label>
              <input
                id="rd-ov-service"
                type="text"
                value={draft.overrideServiceCode}
                onChange={(e) => edit('overrideServiceCode', e.target.value)}
                {...markProps('overrideServiceCode')}
                placeholder="Ví dụ: ECO"
                className="w-full rounded-md border border-(--border-subtle) bg-(--bg-surface) px-3 py-2 font-mono text-sm"
              />
            </div>
          </div>

          {validationErrors.length > 0 && (
            <div
              id={ERROR_ID}
              role="alert"
              data-testid="routing-decision-validation"
              className="space-y-1 rounded-md border border-(--status-risk-text) p-3 text-sm text-(--status-risk-text)"
            >
              <p className="font-semibold">Vui lòng kiểm tra lại dữ liệu đầu vào:</p>
              <ul className="list-disc space-y-0.5 pl-5">
                {validationErrors.map((err) => (
                  <li key={err}>{err}</li>
                ))}
              </ul>
            </div>
          )}

          <button
            type="submit"
            data-testid="routing-decision-run"
            className={`btn-primary ${BUTTON}`}
            disabled={busy}
          >
            <Play aria-hidden="true" className="h-4 w-4" />
            {busy ? 'Đang định tuyến…' : 'Tính quyết định chọn hãng'}
          </button>
        </form>
      </section>

      {disabledCorr !== undefined && (
        <section
          role="alert"
          data-testid="routing-auto-disabled"
          className="modern-card space-y-2 p-5"
        >
          <h2 className="flex items-center gap-2 font-semibold">
            <ShieldAlert aria-hidden="true" className="h-5 w-5 text-(--status-warn-text)" />
            Cửa hàng chưa bật chế độ tự động chọn hãng (AUTO_ROUTING_DISABLED)
          </h2>
          <p className="text-sm text-(--text-secondary)">
            Hãy chọn một chiến lược cụ thể (Rẻ nhất / Nhanh nhất / Cân bằng) ngay trên biểu mẫu,
            hoặc bật tự động chọn hãng trong cấu hình của cửa hàng.
          </p>
          <CorrelationId value={disabledCorr} />
          <Link href="/settings/routing-policy" className={`btn-secondary ${BUTTON}`}>
            Mở cấu hình tự động chọn hãng
          </Link>
        </section>
      )}

      {errorBanner && (
        <section
          role="alert"
          data-testid="routing-decision-error"
          className="modern-card space-y-2 p-5"
        >
          <p className="flex items-center gap-2 font-semibold">
            <AlertTriangle aria-hidden="true" className="h-4 w-4 text-(--status-risk-text)" />
            {errorBanner.message}
          </p>
          <CorrelationId value={errorBanner.correlationId} />
        </section>
      )}

      {result && (
        <section
          data-testid="routing-decision-result"
          aria-label="Kết quả quyết định chọn hãng"
          className="modern-card space-y-5 p-5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="space-y-1">
              <h2 className="flex items-center gap-2 text-lg font-semibold">
                <CheckCircle2 aria-hidden="true" className="h-5 w-5 text-(--status-ok-text)" />
                {DECISION_SOURCE_LABELS[result.data.decision.source]}
              </h2>
              <p className="text-xs text-(--text-secondary)">
                Chiến lược: <strong>{STRATEGY_LABELS[result.data.decision.strategy]}</strong> ·
                Nguồn chính sách:{' '}
                {result.data.decision.policy.source === 'SHOP'
                  ? `Chính sách shop (v${result.data.decision.policy.version})`
                  : 'Chọn trực tiếp trên yêu cầu'}
              </p>
            </div>
            <span className="text-xs text-(--text-secondary) tabular-nums">
              Trọng số SEL-02 ({result.data.decision.weights.source} v
              {result.data.decision.weights.version}): Giá{' '}
              {result.data.decision.weights.cost_weight}% · Tốc độ{' '}
              {result.data.decision.weights.speed_weight}% · Độ tin cậy{' '}
              {result.data.decision.weights.reliability_weight}% (chưa áp dụng theo BR-SEL-03)
            </span>
          </div>

          {result.data.decision.override && (
            <div
              role="status"
              data-testid="routing-override-status"
              className="rounded-md border border-(--border-subtle) p-3 text-sm"
            >
              {result.data.decision.override.status === 'APPLIED' ? (
                <p className="font-medium text-(--status-ok-text)">
                  Đã áp dụng ghi đè thủ công cho dịch vụ{' '}
                  <code className="font-mono">{result.data.decision.override.service_code}</code>.
                </p>
              ) : (
                <p className="font-medium text-(--status-warn-text)">
                  Ghi đè thủ công cho dịch vụ{' '}
                  <code className="font-mono">{result.data.decision.override.service_code}</code> bị
                  từ chối (OPTION_NOT_ELIGIBLE) — giữ nguyên lựa chọn theo chính sách.
                </p>
              )}
            </div>
          )}

          {result.data.decision.selected ? (
            <div
              data-testid="routing-selected-option"
              className="rounded-md border border-(--border-subtle) p-4"
            >
              <h3 className="mb-2 text-sm font-semibold">Tuyến được chọn ưu tiên</h3>
              <dl className="grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
                <div>
                  <dt className="text-xs text-(--text-secondary)">Hãng &amp; dịch vụ</dt>
                  <dd className="font-semibold">
                    {result.data.decision.selected.carrier_code} ·{' '}
                    <code className="font-mono">{result.data.decision.selected.service_code}</code>
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-(--text-secondary)">Tổng cước</dt>
                  <dd className="font-semibold tabular-nums">
                    {formatVnd(result.data.decision.selected.total_fee_vnd)}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-(--text-secondary)">Thời gian dự kiến (SLA)</dt>
                  <dd>{formatSla(result.data.decision.selected.sla_days)}</dd>
                </div>
                <div>
                  <dt className="text-xs text-(--text-secondary)">Huy hiệu &amp; điểm cân bằng</dt>
                  <dd>
                    {result.data.decision.selected.badges.length
                      ? result.data.decision.selected.badges.join(', ')
                      : 'Không có'}
                    {result.data.decision.selected.balanced_score !== null
                      ? ` · Điểm ${result.data.decision.selected.balanced_score}/100`
                      : ''}
                  </dd>
                </div>
              </dl>
            </div>
          ) : (
            <p data-testid="routing-no-option" className="text-sm text-(--text-secondary)">
              Không có tuyến vận chuyển khả dụng còn hạn cho kiện hàng này (NO_ELIGIBLE_OPTION).
            </p>
          )}

          <div className="space-y-2">
            <h3 className="text-sm font-semibold">
              Chuỗi dự phòng tất định ({result.data.decision.fallback.length} tuyến)
            </h3>
            {result.data.decision.fallback.length === 0 ? (
              <p className="text-sm text-(--text-secondary)">Không có tuyến dự phòng bổ sung.</p>
            ) : (
              <div className="overflow-x-auto">
                <table data-testid="routing-fallback-table" className="w-full text-left text-sm">
                  <caption className="sr-only">
                    Thứ tự dự phòng các tuyến khả dụng nếu tuyến ưu tiên không đặt được
                  </caption>
                  <thead className="text-xs text-(--text-secondary)">
                    <tr>
                      <th scope="col" className="px-3 py-2 font-medium">
                        Thứ tự
                      </th>
                      <th scope="col" className="px-3 py-2 font-medium">
                        Hãng &amp; dịch vụ
                      </th>
                      <th scope="col" className="px-3 py-2 font-medium">
                        Tổng cước
                      </th>
                      <th scope="col" className="px-3 py-2 font-medium">
                        SLA
                      </th>
                      <th scope="col" className="px-3 py-2 font-medium">
                        Thao tác
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {result.data.decision.fallback.map((opt, idx) => (
                      <tr
                        key={`${opt.carrier_account_id}:${opt.service_code}`}
                        className="border-t border-(--border-subtle)"
                      >
                        <td className="px-3 py-2 tabular-nums">#{idx + 1}</td>
                        <td className="px-3 py-2">
                          <span className="font-medium">{opt.carrier_code}</span> ·{' '}
                          <code className="font-mono text-xs">{opt.service_code}</code>
                        </td>
                        <td className="px-3 py-2 tabular-nums">{formatVnd(opt.total_fee_vnd)}</td>
                        <td className="px-3 py-2">{formatSla(opt.sla_days)}</td>
                        <td className="px-3 py-2">
                          <button
                            type="button"
                            data-testid={`routing-override-btn-${opt.service_code}`}
                            className={`btn-secondary ${BUTTON}`}
                            disabled={busy}
                            onClick={() => handleInlineOverride(opt)}
                          >
                            Ghi đè chọn tuyến này
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <CorrelationId value={result.correlationId} />
        </section>
      )}
    </div>
  );
}

export function RoutingDecisionPanel() {
  return (
    <SessionScreen
      title="Định tuyến & chọn hãng tự động"
      intro="Xem tuyến vận chuyển được chính sách shop đề xuất, thứ tự dự phòng tất định và ghi đè thủ công minh bạch."
    >
      {(token, onSessionInvalid) => (
        <RoutingDecisionContent key={token} token={token} onSessionInvalid={onSessionInvalid} />
      )}
    </SessionScreen>
  );
}
