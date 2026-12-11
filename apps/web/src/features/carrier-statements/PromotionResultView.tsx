import React from 'react';
import Link from 'next/link';
import type { CarrierStatementPromotion } from '@shipde/contracts';
import { ArrowUpRight, CheckCircle2 } from 'lucide-react';
import { TechnicalDetails } from '@/components/notifications/StatePanels';
import { vnd } from './labels';
import { PROMOTED_BATCH_OUTCOME } from './promotion-labels';
import { shortTime } from './read-labels';

/**
 * Displays a verified 201 (created) or 200 (duplicate replay) promotion result with per-batch
 * CREATED / SUPERSEDED outcomes, integer VND amounts, lineage and correlation id.
 */
export function PromotionResultView({
  data,
  replay,
  periodRange,
  fileName,
  correlationId,
}: {
  data: CarrierStatementPromotion;
  replay: boolean;
  periodRange: string | null;
  fileName?: string;
  correlationId: string | null;
}) {
  const createdCount = data.batches.filter((b) => b.outcome === 'CREATED').length;
  const supersededCount = data.batches.length - createdCount;

  return (
    <div data-testid="promotion-result" className="space-y-4">
      <div
        role="status"
        data-testid={replay ? 'promotion-replay' : 'promotion-created'}
        className="flex items-start gap-2.5 rounded-lg border border-(--status-ok-border) bg-(--status-ok-bg) p-3 text-sm text-(--status-ok-text)"
      >
        <CheckCircle2 aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
        <div className="space-y-1">
          <p className="font-semibold">
            {replay
              ? `Bảng kê bản ${data.revision} đã được chuyển vào kỳ đối soát này trước đó`
              : `Đã chuyển bảng kê bản ${data.revision} thành lô đối soát`}
          </p>
          <p>
            {replay
              ? 'Đây là kết quả đã lưu từ lần chuyển trước; không có lô hay dòng trùng lặp nào được ghi thêm.'
              : `Đã ghi ${data.batches.length} lô (${createdCount} tạo mới, ${supersededCount} thay thế bản cũ).`}
          </p>
        </div>
      </div>

      <dl className="grid grid-cols-1 gap-x-4 gap-y-2 text-sm sm:grid-cols-2 lg:grid-cols-4">
        <div>
          <dt className="text-xs text-(--text-muted)">Kỳ đối soát</dt>
          <dd data-testid="promotion-result-period" className="font-medium">
            {periodRange ?? 'Kỳ đối soát đã chọn'}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-(--text-muted)">Bảng kê &amp; phiên bản</dt>
          <dd className="wrap-anywhere font-medium">
            Bản {data.revision}
            {fileName ? ` · ${fileName}` : ''}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-(--text-muted)">Thời điểm chuyển</dt>
          <dd className="tabular-nums">{shortTime(data.promoted_at)}</dd>
        </div>
        <div>
          <dt className="text-xs text-(--text-muted)">Liên kết tệp gốc</dt>
          <dd data-testid="promotion-raw-file">
            {data.raw_source_file_id ? (
              'Đã liên kết'
            ) : (
              <span className="text-(--text-secondary)">Chưa có tệp gốc khớp SHA-256</span>
            )}
          </dd>
        </div>
      </dl>

      <div className="max-w-full overflow-x-auto">
        <table className="block w-full border-collapse text-sm sm:table">
          <caption className="pb-1.5 text-left font-medium">
            Các lô đối soát đã ghi ({data.batches.length})
          </caption>
          <thead className="sr-only bg-(--bg-subtle) sm:not-sr-only sm:table-header-group">
            <tr className="border-b border-(--border-subtle) text-left text-(--text-secondary)">
              <th scope="col" className="py-1.5 pr-3">
                Mã lô
              </th>
              <th scope="col" className="py-1.5 pr-3">
                Kết quả
              </th>
              <th scope="col" className="hidden py-1.5 pr-3 sm:table-cell">
                Số dòng
              </th>
              <th scope="col" className="py-1.5 pr-3 text-right">
                Số tiền đối soát
              </th>
            </tr>
          </thead>
          <tbody className="block sm:table-row-group divide-y divide-(--border-subtle)">
            {data.batches.map((batch) => {
              const badge = PROMOTED_BATCH_OUTCOME[batch.outcome];
              return (
                <tr
                  key={batch.settlement_batch_id}
                  data-testid="promoted-batch"
                  className="grid grid-cols-2 gap-x-2 py-2 sm:table-row"
                >
                  <th
                    scope="row"
                    className="min-w-0 break-all text-left py-2 pr-3 align-top font-mono font-normal sm:align-middle"
                  >
                    <span className="block">{batch.external_batch_ref}</span>
                    <span className="mt-1 block font-sans text-xs tabular-nums text-(--text-secondary) sm:hidden">
                      {batch.line_count} dòng
                    </span>
                    <TechnicalDetails>
                      <p>
                        Mã lô hệ thống:{' '}
                        <code className="break-all">{batch.settlement_batch_id}</code>
                      </p>
                      {batch.superseded_import_id && (
                        <p>
                          Mã bản nhập bị thay thế:{' '}
                          <code className="break-all">{batch.superseded_import_id}</code>
                        </p>
                      )}
                    </TechnicalDetails>
                  </th>
                  <td className="py-2 pr-3 align-top whitespace-nowrap sm:align-middle">
                    <span className={badge.badge}>{badge.label}</span>
                  </td>
                  <td className="hidden py-2 pr-3 tabular-nums sm:table-cell">
                    {batch.line_count}
                  </td>
                  <td className="col-span-2 py-2 pr-3 text-right align-top tabular-nums whitespace-nowrap font-medium sm:align-middle">
                    <span className="block text-xs text-(--text-secondary) sm:hidden">
                      Số tiền đối soát
                    </span>
                    {vnd(batch.carrier_reported_amount_vnd)}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-(--border-subtle) pt-3">
        <div data-testid="promotion-result-technical">
          <TechnicalDetails>
            <p>
              Mã kỳ: <code className="break-all">{data.period_id}</code>
            </p>
            <p>
              Mã bảng kê: <code className="break-all">{data.import_id}</code>
            </p>
            {data.raw_source_file_id && (
              <p>
                Mã tệp gốc: <code className="break-all">{data.raw_source_file_id}</code>
              </p>
            )}
            {correlationId && (
              <p>
                Mã tra cứu: <code className="break-all">{correlationId}</code>
              </p>
            )}
          </TechnicalDetails>
        </div>
        <Link href="/reconciliation/settlement-batches" className="btn-secondary min-h-10 text-xs">
          <span>Xem danh sách lô đối soát</span>
          <ArrowUpRight aria-hidden="true" className="h-4 w-4" />
        </Link>
      </div>
    </div>
  );
}
