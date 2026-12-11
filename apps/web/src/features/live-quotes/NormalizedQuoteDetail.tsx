'use client';

import { AlertTriangle, ChevronDown, ChevronUp, Clock, RefreshCw } from 'lucide-react';
import { useId, useState } from 'react';
import { formatTimestamp } from '@/features/cod-ledger/labels';
import { formatVnd } from '@/features/finding-cases/case-labels';
import { quoteServiceLabel } from './quote-service-label';
import type { LiveQuoteOptionView } from './live-quotes-api';
import {
  EXPIRY_SOURCE_LABEL,
  effectiveQuoteState,
  FEE_COMPONENT_LABELS,
  formatPickupWindow,
  formatRemainingExpiry,
  formatSlaDays,
  type NormalizedQuoteVat,
  VAT_STATE_META,
} from './normalized-quote';

function vatCaption(vat: NormalizedQuoteVat): string {
  switch (vat.state) {
    case 'SEPARATE':
      return `Gồm VAT tách dòng: ${formatVnd(vat.amount_vnd)}`;
    case 'INCLUDED':
      return 'Tổng cước đã gồm VAT';
    case 'EXCLUDED':
      return 'Tổng cước chưa gồm VAT';
    case 'UNKNOWN':
      return 'Hãng chưa nêu tình trạng VAT';
  }
}

function vatRowValue(vat: NormalizedQuoteVat): string {
  switch (vat.state) {
    case 'SEPARATE':
      return `Tách dòng (${formatVnd(vat.amount_vnd)})`;
    case 'INCLUDED':
      return 'Đã gồm VAT (không tách lẻ)';
    case 'EXCLUDED':
      return 'Chưa gồm VAT (hãng không tách số tiền)';
    case 'UNKNOWN':
      return 'Chưa nêu VAT (không tự giả định)';
  }
}

export function LiveQuoteOptionRow({
  carrierLabel,
  option,
  nowMs,
  defaultExpanded,
  retrying,
  onRefreshAccount,
}: {
  carrierLabel: string;
  option: LiveQuoteOptionView;
  nowMs: number;
  defaultExpanded: boolean;
  retrying: boolean;
  onRefreshAccount: () => void;
}) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const detailId = useId();
  const normalized = option.normalized;
  const serviceLabel = quoteServiceLabel(option.service_code);

  if (!normalized) {
    return (
      <li className="space-y-2 py-3.5" data-testid={`quote-option-${option.service_code}`}>
        <div className="flex flex-col gap-2.5 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-sm font-semibold text-(--text-primary)">
                {serviceLabel}
              </span>
              <span className="badge-info">Báo giá cơ bản</span>
            </div>
            <p className="text-xs text-(--text-secondary)">
              SLA:{' '}
              {option.sla_days
                ? formatSlaDays(option.sla_days.min_days, option.sla_days.max_days)
                : 'Hãng không cam kết'}
              {option.expires_at ? (
                <> · Hết hạn: {formatTimestamp(option.expires_at)}</>
              ) : (
                <> · Hãng không nêu thời hạn</>
              )}
            </p>
            <p className="text-xs text-(--text-secondary)">
              Chưa có bảng phân tách thành phần phí chuẩn hóa và tình trạng VAT từ hãng.
            </p>
          </div>
          <div className="text-left sm:shrink-0 sm:text-right">
            <p className="text-base font-bold tabular-nums text-(--text-primary)">
              {formatVnd(option.total_fee_vnd)}
            </p>
          </div>
        </div>
      </li>
    );
  }

  const liveState = effectiveQuoteState(normalized, nowMs);
  const isExpired = liveState === 'EXPIRED';
  const vatMeta = VAT_STATE_META[normalized.vat.state];
  const remainingText = formatRemainingExpiry(normalized.expires_at, nowMs);

  return (
    <li className="space-y-3 py-4" data-testid={`quote-option-${option.service_code}`}>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 flex-1 space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-sm font-semibold text-(--text-primary)">
              {serviceLabel}
            </span>
            <span className={isExpired ? 'badge-risk' : 'badge-ok'}>
              {isExpired ? 'Đã hết hạn' : 'Còn hiệu lực'}
            </span>
            <span className={vatMeta.badgeClass}>{vatMeta.label}</span>
          </div>

          <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-(--text-secondary)">
            <span>SLA: {formatSlaDays(normalized.sla.min_days, normalized.sla.max_days)}</span>
            {normalized.sla.estimated_delivery_at ? (
              <span>· Giao dự kiến: {formatTimestamp(normalized.sla.estimated_delivery_at)}</span>
            ) : null}
            <span className="inline-flex items-center gap-1">
              <Clock aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
              {isExpired
                ? `Hết hạn lúc ${formatTimestamp(normalized.expires_at)}`
                : `${remainingText} (đến ${formatTimestamp(normalized.expires_at)})`}
            </span>
          </p>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 sm:shrink-0 sm:justify-end">
          <div className="text-left sm:text-right">
            <p className="text-base font-bold tabular-nums text-(--text-primary)">
              {formatVnd(normalized.total_payable_vnd)}
            </p>
            <p className="text-xs text-(--text-secondary)">{vatCaption(normalized.vat)}</p>
          </div>

          <button
            type="button"
            aria-expanded={expanded}
            aria-controls={detailId}
            onClick={() => setExpanded((prev) => !prev)}
            className="btn-secondary min-h-10 px-3 py-2 text-xs"
          >
            {expanded ? (
              <>
                <ChevronUp aria-hidden="true" className="h-4 w-4" />
                Thu gọn chi tiết
              </>
            ) : (
              <>
                <ChevronDown aria-hidden="true" className="h-4 w-4" />
                Xem chi tiết phí
              </>
            )}
          </button>
        </div>
      </div>

      {isExpired ? (
        <div
          role="status"
          data-testid={`quote-expired-notice-${option.service_code}`}
          className="flex flex-wrap items-center justify-between gap-2.5 rounded-lg border border-(--status-risk-border) bg-(--status-risk-bg) px-3.5 py-2.5 text-xs text-(--status-risk-text)"
        >
          <p className="flex items-start gap-2 font-medium">
            <AlertTriangle aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
            <span>
              Báo giá đã hết hiệu lực lúc {formatTimestamp(normalized.expires_at)} — cần làm mới
              trước khi tạo vận đơn.
            </span>
          </p>
          <button
            type="button"
            disabled={retrying}
            onClick={onRefreshAccount}
            className="btn-secondary min-h-10 px-3 py-1.5 text-xs"
          >
            <RefreshCw aria-hidden="true" className="h-3.5 w-3.5" />
            {retrying ? 'Đang làm mới…' : 'Làm mới báo giá tài khoản này'}
          </button>
        </div>
      ) : null}

      {expanded ? (
        <section
          id={detailId}
          aria-label={`Chi tiết báo giá chuẩn hóa ${carrierLabel} ${serviceLabel}`}
          data-testid={`quote-breakdown-${option.service_code}`}
          className="space-y-3 rounded-lg border border-(--border-subtle) bg-(--bg-subtle) p-3.5 sm:p-4"
        >
          <table className="w-full text-sm">
            <caption className="sr-only">
              Bảng thành phần phí chuẩn hóa dịch vụ {serviceLabel} của {carrierLabel}
            </caption>
            <thead>
              <tr className="border-b border-(--border-strong) text-xs font-semibold text-(--text-secondary)">
                <th scope="col" className="pb-2 pr-3 text-left">
                  Thành phần phí
                </th>
                <th scope="col" className="pb-2 pl-3 text-right">
                  Số tiền (VND)
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-(--border-subtle)">
              {normalized.components.map((component) => (
                <tr key={component.code}>
                  <th scope="row" className="py-2 pr-3 text-left font-medium text-(--text-primary)">
                    {FEE_COMPONENT_LABELS[component.code]}
                  </th>
                  <td className="py-2 pl-3 text-right font-semibold whitespace-nowrap tabular-nums text-(--text-primary)">
                    {formatVnd(component.amount_vnd)}
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot className="border-t border-(--border-strong)">
              {normalized.subtotal_excl_vat_vnd !== null ? (
                <tr className="border-b border-(--border-subtle)">
                  <th scope="row" className="py-2 pr-3 text-left text-xs text-(--text-secondary)">
                    Tạm tính chưa VAT
                  </th>
                  <td className="py-2 pl-3 text-right text-xs font-semibold whitespace-nowrap tabular-nums text-(--text-primary)">
                    {formatVnd(normalized.subtotal_excl_vat_vnd)}
                  </td>
                </tr>
              ) : null}
              <tr className="border-b border-(--border-subtle)">
                <th scope="row" className="py-2 pr-3 text-left text-xs text-(--text-secondary)">
                  Tình trạng thuế GTGT (VAT)
                </th>
                <td className="py-2 pl-3 text-right text-xs font-medium text-(--text-primary)">
                  {vatRowValue(normalized.vat)}
                </td>
              </tr>
              <tr>
                <th
                  scope="row"
                  className="pt-2.5 pr-3 text-left text-sm font-semibold text-(--text-primary)"
                >
                  Tổng cước phải trả
                </th>
                <td className="pt-2.5 pl-3 text-right text-sm font-bold whitespace-nowrap tabular-nums text-(--text-primary)">
                  {formatVnd(normalized.total_payable_vnd)}
                </td>
              </tr>
            </tfoot>
          </table>

          <p className="text-xs text-(--text-secondary)">{vatMeta.explanation}</p>

          <dl className="grid gap-3 border-t border-(--border-subtle) pt-3 text-xs sm:grid-cols-2 lg:grid-cols-3">
            <div className="space-y-0.5">
              <dt className="font-medium text-(--text-secondary)">Cam kết thời gian giao (SLA)</dt>
              <dd className="font-semibold text-(--text-primary)">
                {formatSlaDays(normalized.sla.min_days, normalized.sla.max_days)}
              </dd>
            </div>
            <div className="space-y-0.5">
              <dt className="font-medium text-(--text-secondary)">Ngày giao dự kiến (EDD)</dt>
              <dd className="font-semibold tabular-nums text-(--text-primary)">
                {normalized.sla.estimated_delivery_at
                  ? formatTimestamp(normalized.sla.estimated_delivery_at)
                  : 'Hãng không nêu'}
              </dd>
            </div>
            <div className="space-y-0.5">
              <dt className="font-medium text-(--text-secondary)">Khung giờ lấy hàng</dt>
              <dd className="font-semibold tabular-nums text-(--text-primary)">
                {formatPickupWindow(normalized.pickup_window)}
              </dd>
            </div>
            <div className="space-y-0.5">
              <dt className="font-medium text-(--text-secondary)">Thời điểm nhận báo giá</dt>
              <dd className="font-semibold tabular-nums text-(--text-primary)">
                {formatTimestamp(normalized.received_at)}
              </dd>
            </div>
            <div className="space-y-0.5">
              <dt className="font-medium text-(--text-secondary)">Hiệu lực & nguồn hết hạn</dt>
              <dd className="font-semibold tabular-nums text-(--text-primary)">
                {formatTimestamp(normalized.expires_at)} ·{' '}
                {EXPIRY_SOURCE_LABEL[normalized.expiry_source]}
              </dd>
            </div>
            <div className="space-y-0.5">
              <dt className="font-medium text-(--text-secondary)">Phiên bản danh mục phí</dt>
              <dd className="font-mono font-semibold text-(--text-primary)">
                {normalized.fee_catalog_revision}
              </dd>
            </div>
          </dl>
        </section>
      ) : null}
    </li>
  );
}
