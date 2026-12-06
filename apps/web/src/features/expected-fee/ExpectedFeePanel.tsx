'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import {
  CorrelationId,
  ErrorPanel,
  ForbiddenPanel,
  LoadingPanel,
} from '@/components/notifications/StatePanels';
import { SessionScreen, type SessionInvalid } from '@/features/cod-ledger/SessionScreen';
import { beginLedgerSession, isCurrentSession } from '@/features/cod-ledger/session-end';
import { formatVnd } from '@/features/finding-cases/case-labels';
import {
  type ExpectedFeeComponent,
  type ExpectedFeeReason,
  type ExpectedFeeResultData,
  getShipmentExpectedFee,
  type RateVersionStatus,
  type RateZone,
  type ShipmentExpectedFee,
} from './expected-fee-api';

const REASON_LABELS: Record<ExpectedFeeReason, string> = {
  WEIGHT_MISSING: 'Thiếu khối lượng hợp lệ (HVC, shop khai báo và kích thước đều trống).',
  DIMENSIONS_INVALID: 'Kích thước kiện hàng không hợp lệ và bị bỏ qua.',
  ROUTE_UNRESOLVED: 'Chưa xác định được tỉnh kho gửi hoặc tỉnh người nhận.',
  NO_RATE_CARD: 'Không tìm thấy bảng giá nền còn hiệu lực vào ngày tạo vận đơn.',
  RATE_CARD_OVERLAP: 'Có nhiều hơn một bảng giá nền trùng ngày hiệu lực (mơ hồ).',
  RATE_CARD_INVALID: 'Hệ số quy đổi thể tích trên bảng giá không hợp lệ.',
  NO_TIER: 'Khối lượng tính cước vượt ngoài mọi nấc trọng lượng.',
  TIER_OVERLAP: 'Các nấc trọng lượng trên bảng giá bị chồng lấn.',
  TIER_INVALID: 'Bảng giá chứa nấc trọng lượng không hợp lệ.',
  TOO_MANY_TIERS: 'Bảng giá vượt quá giới hạn 200 nấc trọng lượng.',
  ZONE_UNRESOLVED: 'Chưa có bảng ánh xạ vùng liên tỉnh cho phiên bản biểu phí đã duyệt.',
  ZONE_NOT_PRICED: 'Phiên bản biểu phí đã duyệt chưa cấu hình giá cho vùng này.',
  ABOVE_LAST_BRACKET: 'Khối lượng vượt nấc cao nhất và không có bước tăng thêm.',
  AMOUNT_OUT_OF_RANGE: 'Số tiền tính toán vượt ngoài phạm vi số nguyên an toàn.',
};

const WEIGHT_BASIS_LABELS = {
  CARRIER_CHARGED: 'Khối lượng HVC tính cước (ưu tiên theo BR-AUD-04)',
  SHOP_DECLARED: 'Khối lượng shop khai báo',
  VOLUMETRIC: 'Khối lượng quy đổi thể tích',
} as const;

const RATE_VERSION_STATUS_LABELS: Record<RateVersionStatus, string> = {
  APPLIED: 'Áp dụng phiên bản biểu phí đã phê duyệt (chính thức)',
  NOT_GRANTED: 'Tài khoản HVC ngoài phạm vi cấp quyền — hiển thị bảng giá nền tham khảo',
  SERVICE_UNRESOLVED: 'Chưa xác định dịch vụ báo giá — hiển thị bảng giá nền tham khảo',
  SERVICE_AMBIGUOUS: 'Đơn có nhiều hơn một dịch vụ báo giá — hiển thị bảng giá nền tham khảo',
  UNCOVERED: 'Chưa có phiên bản biểu phí đã duyệt hiệu lực ngày này — dùng bảng giá nền tham khảo',
};

const STATUS_LABELS: Record<ShipmentExpectedFee['status'], string> = {
  CALCULATED: 'Đã tính cước (CALCULATED)',
  DATA_INCOMPLETE: 'Thiếu dữ liệu (DATA_INCOMPLETE)',
  NO_RATE: 'Chưa có biểu phí (NO_RATE)',
  RATE_AMBIGUOUS: 'Biểu phí mơ hồ (RATE_AMBIGUOUS)',
};

const ZONE_LABELS: Record<RateZone, string> = {
  INTRA_PROVINCE: 'Nội tỉnh (INTRA_PROVINCE)',
  INTRA_REGION: 'Nội miền (INTRA_REGION)',
  ADJACENT_REGION: 'Cận miền (ADJACENT_REGION)',
  INTER_REGION: 'Liên miền (INTER_REGION)',
  SPECIAL: 'Vùng đặc biệt (SPECIAL)',
};

const VAT_ROUNDING_LABELS = {
  HALF_UP: 'làm tròn gần nhất (HALF_UP)',
  UP: 'làm tròn lên (UP)',
  DOWN: 'làm tròn xuống (DOWN)',
} as const;

function formatGrams(value: number | null): string {
  if (value === null) return '—';
  return `${value.toLocaleString('vi-VN')} g`;
}

function formatEvaluatedAt(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  try {
    return new Intl.DateTimeFormat('vi-VN', {
      dateStyle: 'short',
      timeStyle: 'medium',
      timeZone: 'Asia/Ho_Chi_Minh',
    }).format(date);
  } catch {
    return iso;
  }
}

function renderComponentDetail(component: ExpectedFeeComponent): string {
  if (component.code === 'VAT') {
    const pct = (component.vat_rate_bps / 100).toFixed(2).replace(/\.00$/, '');
    return `Thuế suất ${pct}% (${component.prices_include_vat ? 'đã gồm VAT' : 'cộng thêm VAT'}, ${VAT_ROUNDING_LABELS[component.vat_rounding]})`;
  }
  if ('tier' in component) {
    const t = component.tier;
    return `Nấc (${formatGrams(t.weight_from_g)} – ${formatGrams(t.weight_to_g)}], cơ bản ${formatVnd(t.base_fee)}, bước tăng ${formatVnd(t.step_fee)} × ${t.steps}`;
  }
  const extra = component.extra_steps
    ? `, cộng ${component.extra_steps.count} bước × ${formatVnd(component.extra_steps.fee_vnd)} (${component.extra_steps.step_g} g/bước)`
    : '';
  return `Nấc đến ${formatGrams(component.bracket.up_to_g)} (${formatVnd(component.bracket.fee_vnd)}), làm tròn ${formatGrams(component.rounded_g)}${extra}`;
}

type ViewState =
  | { kind: 'loading' }
  | { kind: 'ready'; data: ExpectedFeeResultData; correlationId: string | null }
  | { kind: 'forbidden'; correlationId: string | null }
  | { kind: 'not_found'; correlationId: string | null }
  | { kind: 'error'; message: string; correlationId: string | null };

function ExpectedFeeContent({
  shipmentId,
  token,
  onSessionInvalid,
}: {
  shipmentId: string;
  token: string;
  onSessionInvalid: SessionInvalid;
}) {
  const [state, setState] = useState<ViewState>({ kind: 'loading' });
  const [reloadNonce, setReloadNonce] = useState(0);

  const navLinks = [
    {
      href: `/shipments/${encodeURIComponent(shipmentId)}/fee-discrepancies`,
      label: 'Chênh lệch phí vận đơn',
    },
    { href: '/reconciliation/rates/effective', label: 'Tra cứu biểu phí hiệu lực' },
    { href: '/reconciliation/audit-runs', label: 'Lịch sử phiên kiểm toán' },
  ];

  useEffect(() => {
    const controller = new AbortController();
    const session = beginLedgerSession(token);
    void getShipmentExpectedFee(token, shipmentId, controller.signal)
      .then((res) => {
        if (!isCurrentSession(session)) return;
        if (!res.ok) {
          if (res.kind === 'unauthorized') {
            onSessionInvalid(session, res.correlationId);
            return;
          }
          if (res.kind === 'forbidden') {
            setState({ kind: 'forbidden', correlationId: res.correlationId });
            return;
          }
          if (res.kind === 'not_found') {
            setState({ kind: 'not_found', correlationId: res.correlationId });
            return;
          }
          setState({
            kind: 'error',
            message:
              res.kind === 'network'
                ? 'Không thể kết nối tới máy chủ để tính cước dự kiến.'
                : 'Không thể tải kết quả cước dự kiến. Vui lòng thử lại.',
            correlationId: res.correlationId,
          });
          return;
        }
        setState({ kind: 'ready', data: res.data, correlationId: res.correlationId });
      })
      .catch((error: unknown) => {
        if (error instanceof DOMException && error.name === 'AbortError') return;
        if (!isCurrentSession(session)) return;
        setState({
          kind: 'error',
          message: 'Không thể tải kết quả cước dự kiến.',
          correlationId: null,
        });
      });
    return () => controller.abort();
  }, [onSessionInvalid, reloadNonce, shipmentId, token]);

  if (state.kind === 'loading') {
    return <LoadingPanel label="Đang tính cước dự kiến theo biểu phí hợp đồng..." />;
  }

  if (state.kind === 'forbidden') {
    return (
      <ForbiddenPanel
        message="Cần đủ cả hai quyền kiểm toán đối soát (reconciliation:run_review_audit) và xem biểu phí hợp đồng (reconciliation:view_contract_rates)."
        correlationId={state.correlationId}
        links={navLinks}
      />
    );
  }

  if (state.kind === 'not_found') {
    return (
      <section
        role="alert"
        data-testid="state-not-found"
        className="rounded-xl border border-amber-200 bg-amber-50 p-5 text-sm text-amber-950 space-y-3"
      >
        <p className="font-semibold">
          Không tìm thấy vận đơn hoặc vận đơn nằm ngoài phạm vi chi nhánh/kho.
        </p>
        <p className="text-xs text-amber-900">
          Kiểm tra lại mã vận đơn hoặc phạm vi chi nhánh/kho được phân quyền. Không có dữ liệu nào
          bị thay đổi.
        </p>
        {state.correlationId ? <CorrelationId value={state.correlationId} /> : null}
        <div className="flex flex-wrap gap-3 pt-1 text-xs">
          <Link
            href="/reconciliation/audit-runs"
            className="inline-flex min-h-10 items-center rounded-lg border border-amber-300 bg-white px-3 py-2 font-medium text-amber-950 hover:bg-amber-100"
          >
            Lịch sử phiên kiểm toán
          </Link>
          <Link
            href="/reconciliation/rates/effective"
            className="inline-flex min-h-10 items-center rounded-lg border border-amber-300 bg-white px-3 py-2 font-medium text-amber-950 hover:bg-amber-100"
          >
            Tra cứu biểu phí hiệu lực
          </Link>
        </div>
      </section>
    );
  }

  if (state.kind === 'error') {
    return (
      <ErrorPanel
        title="Không thể tính cước dự kiến"
        error={{ message: state.message, correlationId: state.correlationId }}
        onRetry={() => {
          setState({ kind: 'loading' });
          setReloadNonce((n) => n + 1);
        }}
      />
    );
  }

  const { fee, evaluatedAt } = state.data;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`inline-flex rounded-full px-3 py-1 text-xs font-semibold ${
              fee.status === 'CALCULATED'
                ? 'bg-emerald-100 text-emerald-900'
                : fee.status === 'DATA_INCOMPLETE'
                  ? 'bg-amber-100 text-amber-900'
                  : 'bg-rose-100 text-rose-900'
            }`}
          >
            {STATUS_LABELS[fee.status]}
          </span>
          <span
            className={`inline-flex rounded-full px-3 py-1 text-xs font-semibold ${
              fee.authoritative ? 'bg-blue-100 text-blue-900' : 'bg-slate-200 text-slate-800'
            }`}
          >
            {fee.authoritative
              ? 'Có hiệu lực pháp lý đối soát (Biểu phí đã duyệt)'
              : 'Chỉ mang tính tham khảo (Chưa đủ căn cứ kết luận sai phí — BR-RATE-01/02)'}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-3 text-sm">
          {navLinks.map((link) => (
            <Link
              key={link.href}
              href={link.href}
              className="inline-flex min-h-10 items-center font-medium text-blue-700 underline-offset-2 hover:underline"
            >
              {link.label}
            </Link>
          ))}
          <button
            type="button"
            onClick={() => {
              setState({ kind: 'loading' });
              setReloadNonce((n) => n + 1);
            }}
            className="inline-flex min-h-10 items-center rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            Tính lại
          </button>
        </div>
      </div>

      {/* Summary cards */}
      <section
        aria-labelledby="expected-fee-summary-heading"
        className="grid gap-4 rounded-xl border border-slate-200 bg-white p-5 shadow-xs md:grid-cols-3"
      >
        <h2 id="expected-fee-summary-heading" className="sr-only">
          Tổng quan cước dự kiến
        </h2>
        <div>
          <p className="text-xs uppercase text-slate-500">Vận đơn / HVC</p>
          <p className="mt-1 font-mono text-sm font-semibold text-slate-900 break-all">
            {fee.tracking_code} ({fee.carrier_code})
          </p>
          <p className="mt-1 text-xs text-slate-600">
            Tuyến:{' '}
            {fee.route_type === 'INTRA_PROVINCE'
              ? 'Nội tỉnh (INTRA_PROVINCE)'
              : fee.route_type === 'INTER_PROVINCE'
                ? 'Liên tỉnh (INTER_PROVINCE)'
                : 'Chưa xác định'}
          </p>
        </div>

        <div>
          <p className="text-xs uppercase text-slate-500">Tổng cước dự kiến</p>
          <p className="mt-1 text-2xl font-bold tabular-nums text-slate-900">
            {fee.expected_total !== null ? formatVnd(fee.expected_total) : 'Không có số tiền'}
          </p>
          <p className="mt-1 text-xs text-slate-600">
            Thời điểm tính: {formatEvaluatedAt(evaluatedAt)}
          </p>
        </div>

        <div>
          <p className="text-xs uppercase text-slate-500">Nguồn biểu phí</p>
          {fee.rate_version ? (
            <div className="mt-1 text-xs text-slate-800 space-y-0.5">
              <p className="font-semibold">
                Phiên bản đã duyệt v{fee.rate_version.version} ({fee.rate_version.service_code})
              </p>
              <p>
                Hiệu lực: {fee.rate_version.effective_from} →{' '}
                {fee.rate_version.effective_to ?? 'Không giới hạn'}
              </p>
              <p>
                Vùng: {fee.rate_version.zone ? ZONE_LABELS[fee.rate_version.zone] : 'Chưa ánh xạ'}
              </p>
            </div>
          ) : fee.rate_card ? (
            <div className="mt-1 text-xs text-slate-800 space-y-0.5">
              <p className="font-semibold">Bảng giá nền v{fee.rate_card.version}</p>
              <p>
                Hiệu lực: {fee.rate_card.effective_from} →{' '}
                {fee.rate_card.effective_to ?? 'Không giới hạn'}
              </p>
              <p className="tabular-nums">Hệ số thể tích: {fee.rate_card.volumetric_divisor}</p>
            </div>
          ) : (
            <p className="mt-1 text-xs text-slate-600">Không áp dụng được biểu phí.</p>
          )}
          {fee.rate_version_status ? (
            <p className="mt-1 text-xs text-slate-600">
              {RATE_VERSION_STATUS_LABELS[fee.rate_version_status]}
            </p>
          ) : null}
        </div>
      </section>

      {/* Reasons banner if any */}
      {fee.reasons.length > 0 ? (
        <section
          aria-labelledby="expected-fee-reasons-heading"
          className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950"
        >
          <h2 id="expected-fee-reasons-heading" className="font-semibold">
            Lý do / Lưu ý tính cước ({fee.reasons.length})
          </h2>
          <ul className="mt-2 list-disc pl-5 space-y-1 text-xs">
            {fee.reasons.map((reason) => (
              <li key={reason}>
                <span className="font-mono font-semibold">{reason}</span>: {REASON_LABELS[reason]}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {/* Weight breakdown */}
      <section
        aria-labelledby="expected-fee-weight-heading"
        className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs"
      >
        <h2 id="expected-fee-weight-heading" className="text-base font-semibold text-slate-900">
          Chi tiết khối lượng tính cước (BR-AUD-04)
        </h2>
        <p className="mt-1 text-xs text-slate-600">
          Căn cứ áp dụng:{' '}
          <span className="font-medium text-slate-900">
            {fee.weight.basis ? WEIGHT_BASIS_LABELS[fee.weight.basis] : 'Chưa xác định'}
          </span>
        </p>
        <dl className="mt-3 grid gap-3 sm:grid-cols-4 text-sm">
          <div className="rounded-lg bg-slate-50 p-3">
            <dt className="text-xs text-slate-500">Tính cước</dt>
            <dd className="mt-1 font-semibold tabular-nums text-slate-900">
              {formatGrams(fee.weight.chargeable_g)}
            </dd>
          </div>
          <div className="rounded-lg bg-slate-50 p-3">
            <dt className="text-xs text-slate-500">HVC báo</dt>
            <dd className="mt-1 font-medium tabular-nums text-slate-800">
              {formatGrams(fee.weight.carrier_charged_g)}
            </dd>
          </div>
          <div className="rounded-lg bg-slate-50 p-3">
            <dt className="text-xs text-slate-500">Shop khai báo</dt>
            <dd className="mt-1 font-medium tabular-nums text-slate-800">
              {formatGrams(fee.weight.declared_g)}
            </dd>
          </div>
          <div className="rounded-lg bg-slate-50 p-3">
            <dt className="text-xs text-slate-500">Quy đổi thể tích</dt>
            <dd className="mt-1 font-medium tabular-nums text-slate-800">
              {formatGrams(fee.weight.volumetric_g)}
            </dd>
          </div>
        </dl>
      </section>

      {/* Components breakdown */}
      <section
        aria-labelledby="expected-fee-components-heading"
        className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs"
      >
        <h2 id="expected-fee-components-heading" className="text-base font-semibold text-slate-900">
          Thành phần phí đã tính
        </h2>
        {fee.components.length === 0 ? (
          <p className="mt-3 text-sm text-slate-600">Chưa có thành phần phí nào được tính.</p>
        ) : (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-xs uppercase text-slate-500">
                  <th className="py-2 pr-3">Mã thành phần</th>
                  <th className="py-2 pr-3">Diễn giải</th>
                  <th className="py-2 text-right">Số tiền</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {fee.components.map((component, idx) => (
                  <tr key={`${component.code}-${idx}`}>
                    <td className="py-2.5 pr-3 font-mono text-xs font-semibold text-slate-900">
                      {component.code}
                    </td>
                    <td className="py-2.5 pr-3 text-xs text-slate-700">
                      {renderComponentDetail(component)}
                    </td>
                    <td className="py-2.5 text-right font-semibold tabular-nums text-slate-900">
                      {formatVnd(component.amount)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {fee.uncovered_components.length > 0 ? (
          <div className="mt-4 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs text-slate-700">
            <span className="font-semibold text-slate-900">Thành phần chưa bao phủ:</span>{' '}
            {fee.uncovered_components.join(', ')}
          </div>
        ) : null}

        {state.correlationId ? (
          <div className="mt-4">
            <CorrelationId value={state.correlationId} />
          </div>
        ) : null}
      </section>
    </div>
  );
}

export function ExpectedFeePanel({ shipmentId }: { shipmentId: string }) {
  return (
    <SessionScreen
      title="Chi tiết cước dự kiến theo vận đơn"
      intro="Xem từng thành phần cước cơ bản và VAT dự kiến theo phiên bản biểu phí hợp đồng đã duyệt hoặc bảng giá nền tham khảo, kèm khối lượng áp dụng và các thành phần chưa bao phủ."
    >
      {(token, onSessionInvalid) => (
        <ExpectedFeeContent
          shipmentId={shipmentId}
          token={token}
          onSessionInvalid={onSessionInvalid}
        />
      )}
    </SessionScreen>
  );
}
