import { priceKey } from '../shipment-create/comparison-choice';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { CarrierChip, carrierInfo } from '@/components/ui/carrier-chip';
import { formatVnd } from '@/features/finding-cases/case-labels';
import { formatTimestamp } from '@/features/cod-ledger/labels';
import {
  FEE_COMPONENT_LABELS,
  formatSlaDays,
  VAT_STATE_META,
} from '@/features/live-quotes/normalized-quote';
import { quoteServiceLabel } from '@/features/live-quotes/quote-service-label';
import { draftLink, expired, type Filter, type QuoteRow } from './route-model';
const unknown = 'Chưa có dữ liệu';
export function OptionRow({
  row,
  alias,
  filter,
  draftId,
  selected,
  locked,
  choose,
  now,
}: {
  row: QuoteRow;
  alias: string;
  filter: Filter;
  draftId: string;
  selected: boolean;
  locked: boolean;
  choose: () => void;
  now: number;
}) {
  const [open, setOpen] = useState(false);
  const { normalized, fetchedAt } = row;
  const blocked = locked || expired(row, now) || !fetchedAt;
  const eta = normalized?.sla.estimated_delivery_at;
  const days =
    fetchedAt && row.sla_days ? formatSlaDays(row.sla_days.min_days, row.sla_days.max_days) : null;
  const fees = row.fees ?? normalized?.components;
  const vat =
    typeof row.vat_included === 'boolean'
      ? row.vat_included
        ? 'Đã gồm VAT'
        : 'Chưa gồm VAT'
      : normalized && normalized.vat.state !== 'UNKNOWN'
        ? VAT_STATE_META[normalized.vat.state].label
        : 'Chưa rõ VAT';
  return (
    <article
      aria-label={carrierInfo(row.carrier_code).name + ' · ' + row.service_code}
      className={
        'grid items-start gap-3 border-t border-(--border-subtle) p-4 sm:grid-cols-2 xl:grid-cols-5 ' +
        (selected ? 'bg-(--bg-app)' : '')
      }
    >
      <div className="space-y-1">
        <CarrierChip code={row.carrier_code} />
        <h3 className="font-semibold">{quoteServiceLabel(row.service_code)}</h3>
        <small>{alias}</small>
        {fetchedAt && (
          <p className="text-xs text-(--text-secondary)">
            {row.handoff?.delivery.source ?? row.carrier_code} · {formatTimestamp(fetchedAt)}
          </p>
        )}
      </div>
      <div className="flex flex-wrap gap-2">
        {(['delivery', 'pickup', 'dropoff'] as const).map((k) => {
          const verdict = row.handoff?.[k];
          return (
            <span
              key={k}
              className={
                verdict?.status === 'CONFIRMED'
                  ? 'badge-ok'
                  : verdict?.status === 'NOT_SUPPORTED'
                    ? 'badge-warn'
                    : 'badge-neutral'
              }
            >
              {{ delivery: 'Giao tới nơi', pickup: 'Lấy tại kho', dropoff: 'Tự gửi' }[k]} ·{' '}
              {verdict?.status === 'CONFIRMED'
                ? 'Đã xác nhận'
                : verdict?.status === 'NOT_SUPPORTED'
                  ? 'Không hỗ trợ'
                  : 'Chưa xác minh'}
            </span>
          );
        })}
      </div>
      <div className="tabular-nums xl:text-right">
        <small>Tổng phí</small>
        <p className="text-xl font-bold">{fetchedAt ? formatVnd(row.total_fee_vnd) : unknown}</p>
        <small>{fetchedAt ? vat : 'Chưa rõ VAT'}</small>
      </div>
      <div>
        <small>Giao dự kiến</small>
        <p className="text-lg font-semibold tabular-nums">
          {fetchedAt && eta ? formatTimestamp(eta) : (days ?? unknown)}
        </p>
        {days && <p>{eta ? days : 'Ngày giao · Chưa có dữ liệu'}</p>}
        <small>
          Giao thành công ·{' '}
          {row.reliability?.rate != null
            ? new Intl.NumberFormat('vi-VN', { style: 'percent', maximumFractionDigits: 1 }).format(
                row.reliability.rate
              ) +
              ' · ' +
              row.reliability.settled +
              ' đơn của shop trong 30 ngày'
            : 'Chưa đủ dữ liệu'}
        </small>
      </div>
      <div className="flex gap-1 xl:flex-col">
        {selected && !blocked ? (
          <a
            className="btn-primary inline-flex min-h-11 items-center"
            href={draftLink(row, filter, draftId)}
            onClick={(e) => {
              if (expired(row, Date.now())) return e.preventDefault();
              if (fetchedAt) {
                try {
                  sessionStorage.setItem(
                    priceKey(row.carrier_account_id, row.service_code, fetchedAt),
                    String(row.total_fee_vnd)
                  );
                } catch {
                  /* The draft asks the shop to choose again if the displayed price is missing. */
                }
              }
            }}
          >
            Dùng
          </a>
        ) : (
          <Button
            type="button"
            className="min-h-11"
            variant="outline"
            disabled={blocked}
            onClick={choose}
          >
            {expired(row, now) ? 'Đã hết hạn' : selected ? 'Dùng' : 'Chọn'}
          </Button>
        )}
        <Button
          type="button"
          className="min-h-11"
          variant="ghost"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {open ? 'Ẩn chi tiết ▴' : 'Chi tiết ▾'}
        </Button>
      </div>
      {open && (
        <div className="col-span-full grid gap-1 rounded-lg bg-(--bg-app) p-3 text-sm">
          <b>Chi tiết phí</b>
          {fetchedAt && fees?.length ? (
            fees.map((f) => (
              <p key={f.code}>
                {Object.hasOwn(FEE_COMPONENT_LABELS, f.code)
                  ? FEE_COMPONENT_LABELS[f.code as keyof typeof FEE_COMPONENT_LABELS]
                  : f.code}{' '}
                · {formatVnd(f.amount_vnd)}
              </p>
            ))
          ) : (
            <p>{unknown}</p>
          )}
          <p>
            Nguồn · {row.handoff?.delivery.source ?? row.carrier_code} · {alias} ·{' '}
            {fetchedAt ? formatTimestamp(fetchedAt) : unknown}
          </p>
          {row.handoff &&
            Object.entries(row.handoff).map(([k, v]) => (
              <p key={k}>
                {{ pickup: 'Lấy tại kho', delivery: 'Giao tới nơi', dropoff: 'Tự gửi' }[k]} ·{' '}
                {v.source}
                {v.reason && ' · ' + v.reason}
              </p>
            ))}
          {row.expires_at && <p>Hết hạn · {formatTimestamp(row.expires_at)}</p>}
        </div>
      )}
    </article>
  );
}
