'use client';

import React from 'react';
import type { CarrierPerformanceRow } from '@shipde/contracts';
import { SectionCard } from '@/components/ui/SectionCard';
import { StatusBadge } from '@/components/ui/StatusBadge';
import { CARRIER_LABEL, formatBps, formatCount, formatVariance, formatVnd } from './labels';

interface CarrierPerformanceTableProps {
  rows: readonly CarrierPerformanceRow[];
}

function OutcomeList({
  outcomes,
  stacked = false,
}: {
  outcomes: CarrierPerformanceRow['outcomes'];
  stacked?: boolean;
}) {
  return (
    <dl
      className={
        stacked
          ? 'grid grid-cols-3 gap-x-3 gap-y-1 text-xs whitespace-nowrap'
          : 'grid grid-cols-2 gap-x-3 gap-y-0.5 text-xs'
      }
    >
      <div className="flex items-baseline justify-between gap-3">
        <dt className="text-(--text-secondary)">Đã giao</dt>
        <dd className="font-medium tabular-nums">{formatCount(outcomes.delivered)}</dd>
      </div>
      <div className="flex items-baseline justify-between gap-3">
        <dt className="text-(--text-secondary)">Hoàn</dt>
        <dd className="font-medium tabular-nums">{formatCount(outcomes.returned)}</dd>
      </div>
      <div className="flex items-baseline justify-between gap-3">
        <dt className="text-(--text-secondary)">Đang xử lý</dt>
        <dd className="font-medium tabular-nums">{formatCount(outcomes.in_progress)}</dd>
      </div>
      <div className="flex items-baseline justify-between gap-3">
        <dt className="text-(--text-secondary)">Đã hủy</dt>
        <dd className="font-medium tabular-nums">{formatCount(outcomes.cancelled)}</dd>
      </div>
      <div
        className={
          stacked
            ? 'flex items-baseline justify-between gap-3'
            : 'col-span-2 flex items-baseline justify-between gap-3 border-t border-(--border-subtle) pt-0.5'
        }
      >
        <dt className="text-(--text-secondary)">Thất lạc / hư hỏng</dt>
        <dd className="font-medium tabular-nums">{formatCount(outcomes.lost_or_damaged)}</dd>
      </div>
    </dl>
  );
}

/**
 * Dense operational carrier comparison table (SCR-REPORT-01, D14).
 * Desktop renders a sticky-header table; mobile (< md) renders structured hairline-separated rows
 * inside the same card with zero hidden metrics and zero horizontal overflow.
 */
export function CarrierPerformanceTable({ rows }: CarrierPerformanceTableProps) {
  return (
    <SectionCard flush className="min-w-0 overflow-hidden" testId="carrier-performance-table-wrap">
      <div
        role="region"
        aria-label="Bảng so sánh hiệu suất hãng vận chuyển"
        tabIndex={0}
        className="hidden overflow-x-auto focus-visible:outline-2 focus-visible:outline-(--border-focus) md:block"
      >
        <table className="modern-table" data-testid="carrier-performance-table">
          <caption className="sr-only">
            Bảng so sánh hiệu suất hãng vận chuyển theo sản lượng, kết quả giao nhận, tỷ lệ và cước
            phí
          </caption>
          <thead>
            <tr>
              <th scope="col" className="sticky top-0 z-10 px-2.5 first:pl-4">
                Hãng
              </th>
              <th scope="col" className="sticky top-0 z-10 px-2.5 text-right">
                Vận đơn
              </th>
              <th scope="col" className="sticky top-0 z-10 px-2.5">
                Kết quả giao nhận
              </th>
              <th scope="col" className="sticky top-0 z-10 px-2.5 text-right">
                Giao thành công
              </th>
              <th scope="col" className="sticky top-0 z-10 px-2.5 text-right">
                Tỷ lệ hoàn
              </th>
              <th scope="col" className="sticky top-0 z-10 px-2.5 text-right">
                Ngoại lệ
              </th>
              <th scope="col" className="sticky top-0 z-10 px-2.5 text-right">
                Báo giá / Thực tính
              </th>
              <th scope="col" className="sticky top-0 z-10 px-2.5 text-right">
                Trung bình / Số đơn
              </th>
              <th scope="col" className="sticky top-0 z-10 px-2.5 last:pr-4 text-right">
                Chênh lệch cước
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const variance = formatVariance(row.cost);
              const label = CARRIER_LABEL[row.carrier_code];
              return (
                <tr key={row.carrier_code} data-testid={`carrier-row-${row.carrier_code}`}>
                  <th
                    scope="row"
                    className="px-2.5 first:pl-4 align-top whitespace-nowrap text-left"
                  >
                    <div className="truncate font-semibold text-(--text-primary)" title={label}>
                      {label}
                    </div>
                  </th>
                  <td className="px-2.5 text-right align-top whitespace-nowrap tabular-nums">
                    <div className="font-semibold text-(--text-primary)">
                      {formatCount(row.shipments)}
                    </div>
                    <div className="text-xs text-(--text-secondary)">
                      Kết thúc: {formatCount(row.settled)}
                    </div>
                  </td>
                  <td className="px-2.5 align-top">
                    <OutcomeList outcomes={row.outcomes} stacked />
                  </td>
                  <td
                    className="px-2.5 text-right align-top whitespace-nowrap font-semibold tabular-nums"
                    data-testid={`carrier-success-rate-${row.carrier_code}`}
                  >
                    <div>{formatBps(row.delivery_success_bps)}</div>
                    {row.delivery_success_bps === null && (
                      <div className="text-xs font-normal text-(--text-secondary)">
                        Chưa kết thúc
                      </div>
                    )}
                  </td>
                  <td
                    className="px-2.5 text-right align-top whitespace-nowrap font-medium tabular-nums"
                    data-testid={`carrier-return-rate-${row.carrier_code}`}
                  >
                    <div>{formatBps(row.return_bps)}</div>
                    {row.return_bps === null && (
                      <div className="text-xs font-normal text-(--text-secondary)">
                        Chưa kết thúc
                      </div>
                    )}
                  </td>
                  <td
                    className="px-2.5 text-right align-top whitespace-nowrap tabular-nums"
                    data-testid={`carrier-exception-rate-${row.carrier_code}`}
                  >
                    <div className="font-medium">{formatBps(row.exception_bps)}</div>
                    <div className="text-xs text-(--text-secondary)">
                      {formatCount(row.with_exception)} đơn
                    </div>
                  </td>
                  <td className="px-2.5 text-right align-top whitespace-nowrap tabular-nums">
                    {row.cost.charged_shipments === 0 ? (
                      <div className="text-xs text-(--text-secondary)">Chưa có cước hãng</div>
                    ) : (
                      <div className="space-y-0.5 text-xs">
                        <div className="text-sm font-semibold text-(--text-primary)">
                          <span className="font-normal text-(--text-secondary)">Thực tính: </span>
                          {formatVnd(row.cost.charged_fee_total)}
                        </div>
                        <div className="text-(--text-secondary)">
                          Báo giá: {formatVnd(row.cost.quoted_fee_of_charged)}
                        </div>
                      </div>
                    )}
                  </td>
                  <td className="px-2.5 text-right align-top whitespace-nowrap tabular-nums text-xs">
                    <div>
                      TB:{' '}
                      {row.cost.average_charged_fee === null
                        ? '—'
                        : formatVnd(row.cost.average_charged_fee)}
                    </div>
                    <div>
                      {row.cost.charged_shipments === 0
                        ? '0 đơn tính cước'
                        : `${formatCount(row.cost.charged_shipments)} đơn`}
                    </div>
                  </td>
                  <td
                    className="px-2.5 last:pr-4 text-right align-top whitespace-nowrap tabular-nums"
                    data-testid={`carrier-variance-${row.carrier_code}`}
                  >
                    <div className="font-semibold text-(--text-primary)">{variance.amountText}</div>
                    <StatusBadge
                      className="mt-1 whitespace-nowrap"
                      label={variance.directionLabel}
                      tone={
                        row.cost.charged_shipments === 0 || row.cost.fee_variance_total === 0
                          ? 'neutral'
                          : row.cost.fee_variance_total > 0
                            ? 'risk'
                            : 'ok'
                      }
                    />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Mobile stacked view (< md): same hairline container, zero nested cards, full metric parity */}
      <ul
        className="divide-y divide-(--border-subtle) md:hidden"
        data-testid="carrier-performance-mobile-list"
      >
        {rows.map((row) => {
          const variance = formatVariance(row.cost);
          const label = CARRIER_LABEL[row.carrier_code];
          return (
            <li
              key={row.carrier_code}
              className="space-y-3 p-4"
              data-testid={`carrier-mobile-${row.carrier_code}`}
            >
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <div>
                  <h3 className="text-base font-semibold text-(--text-primary)">{label}</h3>
                </div>
                <div className="text-right text-sm tabular-nums">
                  <span className="font-semibold">{formatCount(row.shipments)} vận đơn</span>
                  <span className="ml-2 text-xs text-(--text-secondary)">
                    Kết thúc: {formatCount(row.settled)}
                  </span>
                </div>
              </div>

              <div className="border-t border-(--border-subtle) pt-2">
                <OutcomeList outcomes={row.outcomes} />
              </div>

              <dl className="grid grid-cols-3 gap-2 border-t border-(--border-subtle) pt-2 text-xs">
                <div>
                  <dt className="text-(--text-secondary)">Giao thành công</dt>
                  <dd className="mt-0.5 text-sm font-semibold tabular-nums">
                    {formatBps(row.delivery_success_bps)}
                  </dd>
                </div>
                <div>
                  <dt className="text-(--text-secondary)">Tỷ lệ hoàn</dt>
                  <dd className="mt-0.5 text-sm font-medium tabular-nums">
                    {formatBps(row.return_bps)}
                  </dd>
                </div>
                <div>
                  <dt className="text-(--text-secondary)">Ngoại lệ</dt>
                  <dd className="mt-0.5 text-sm font-medium tabular-nums">
                    {formatBps(row.exception_bps)}
                    <span className="block text-xs font-normal text-(--text-secondary)">
                      {formatCount(row.with_exception)} đơn
                    </span>
                  </dd>
                </div>
              </dl>

              <dl className="space-y-1 border-t border-(--border-subtle) pt-2 text-xs tabular-nums">
                <div className="flex items-baseline justify-between gap-2">
                  <dt className="text-(--text-secondary)">Đơn đã tính cước</dt>
                  <dd className="font-medium">{formatCount(row.cost.charged_shipments)}</dd>
                </div>
                <div className="flex items-baseline justify-between gap-2">
                  <dt className="text-(--text-secondary)">Cước báo giá (đơn có cước)</dt>
                  <dd className="font-medium">
                    {row.cost.charged_shipments === 0
                      ? '—'
                      : formatVnd(row.cost.quoted_fee_of_charged)}
                  </dd>
                </div>
                <div className="flex items-baseline justify-between gap-2">
                  <dt className="text-(--text-secondary)">Cước hãng thực tính</dt>
                  <dd className="font-semibold text-(--text-primary)">
                    {row.cost.charged_shipments === 0 ? '—' : formatVnd(row.cost.charged_fee_total)}
                  </dd>
                </div>
                <div className="flex items-baseline justify-between gap-2">
                  <dt className="text-(--text-secondary)">Cước trung bình / đơn</dt>
                  <dd className="font-medium">
                    {row.cost.average_charged_fee === null
                      ? '—'
                      : formatVnd(row.cost.average_charged_fee)}
                  </dd>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <dt className="text-(--text-secondary)">Chênh lệch cước</dt>
                  <dd className="flex flex-wrap items-center justify-end gap-2 text-right tabular-nums">
                    <span className="text-sm font-semibold text-(--text-primary)">
                      {variance.amountText}
                    </span>
                    <StatusBadge
                      label={variance.directionLabel}
                      tone={
                        row.cost.charged_shipments === 0 || row.cost.fee_variance_total === 0
                          ? 'neutral'
                          : row.cost.fee_variance_total > 0
                            ? 'risk'
                            : 'ok'
                      }
                    />
                  </dd>
                </div>
              </dl>
            </li>
          );
        })}
      </ul>
    </SectionCard>
  );
}
