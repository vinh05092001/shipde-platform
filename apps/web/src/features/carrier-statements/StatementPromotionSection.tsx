'use client';

import React, { useId } from 'react';
import Link from 'next/link';
import type { CarrierStatementImport, CarrierStatementPromotion } from '@shipde/contracts';
import { ArrowUpRight, CheckCircle2, Lock, ShieldAlert } from 'lucide-react';
import { CorrelationId } from '@/components/notifications/StatePanels';
import { vnd } from './labels';
import { PromoteStatementDialog } from './PromoteStatementDialog';
import { type PromotionOutcome } from './promotion-api';
import { PROMOTED_BATCH_OUTCOME, promotionFailureCopy } from './promotion-labels';
import { shortTime } from './read-labels';
import { useStatementPromotion } from './useStatementPromotion';

const TONE_CLASS = {
  warn: 'border-(--status-warn-border) bg-(--status-warn-bg) text-(--status-warn-text)',
  risk: 'border-(--status-risk-border) bg-(--status-risk-bg) text-(--status-risk-text)',
} as const;

/**
 * Displays a verified 201 (created) or 200 (duplicate replay) promotion result with per-batch
 * CREATED / SUPERSEDED outcomes, integer VND amounts, lineage and correlation id.
 */
export function PromotionResultView({
  data,
  replay,
  periodRange,
  correlationId,
}: {
  data: CarrierStatementPromotion;
  replay: boolean;
  periodRange: string | null;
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
            {periodRange && <span className="block">{periodRange}</span>}
            <code className="break-all font-mono text-xs text-(--text-secondary)">
              {data.period_id}
            </code>
          </dd>
        </div>
        <div>
          <dt className="text-xs text-(--text-muted)">Phiên bản &amp; mã bảng kê</dt>
          <dd className="tabular-nums font-medium">
            Bản {data.revision}
            <code className="block break-all font-mono text-xs font-normal text-(--text-secondary)">
              {data.import_id}
            </code>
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
              <>
                Đã liên kết
                <code className="block break-all font-mono text-xs text-(--text-secondary)">
                  {data.raw_source_file_id}
                </code>
              </>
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
              <th scope="col" className="hidden py-1.5 sm:table-cell">
                Lô hệ thống / thay thế từ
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
                    <code className="mt-0.5 block break-all font-mono text-xs text-(--text-secondary) sm:hidden">
                      {batch.settlement_batch_id}
                    </code>
                    {batch.superseded_import_id && (
                      <span className="mt-0.5 block font-sans text-xs text-(--text-secondary) sm:hidden">
                        Thay thế:{' '}
                        <code className="break-all font-mono">{batch.superseded_import_id}</code>
                      </span>
                    )}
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
                  <td className="hidden py-2 sm:table-cell">
                    <code className="block break-all font-mono text-xs">
                      {batch.settlement_batch_id}
                    </code>
                    {batch.superseded_import_id && (
                      <span className="mt-0.5 block text-xs text-(--text-secondary)">
                        Thay thế bản nhập:{' '}
                        <code className="break-all font-mono">{batch.superseded_import_id}</code>
                      </span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-(--border-subtle) pt-3">
        <CorrelationId disclosure value={correlationId} />
        <Link href="/reconciliation/settlement-batches" className="btn-secondary min-h-10 text-xs">
          <span>Xem danh sách lô đối soát</span>
          <ArrowUpRight aria-hidden="true" className="h-4 w-4" />
        </Link>
      </div>
    </div>
  );
}

/** Terminal/locked banner rendered on the section itself when the dialog is closed. */
export function PromotionStatusBanner({
  outcome,
  onSignIn,
}: {
  outcome: Exclude<PromotionOutcome, { kind: 'promoted' }>;
  onSignIn: () => void;
}) {
  const copy = promotionFailureCopy(outcome);
  return (
    <div
      role="alert"
      data-testid={
        outcome.kind === 'conflict'
          ? `promotion-banner-conflict-${outcome.conflictCode}`
          : `promotion-banner-${outcome.kind}`
      }
      className={`space-y-1.5 rounded-lg border p-3 text-sm ${TONE_CLASS[copy.tone]}`}
    >
      <p className="flex items-center gap-2 font-semibold">
        {outcome.kind === 'forbidden' ? (
          <Lock aria-hidden="true" className="h-4 w-4 shrink-0" />
        ) : (
          <ShieldAlert aria-hidden="true" className="h-4 w-4 shrink-0" />
        )}
        <span>{copy.title}</span>
      </p>
      <p>{copy.detail}</p>
      {copy.permissions && (
        <code className="block break-all font-mono text-xs text-(--text-secondary)">
          {copy.permissions}
        </code>
      )}
      <CorrelationId disclosure value={outcome.correlationId} />
      {outcome.kind === 'session' && (
        <div className="pt-1">
          <Link href="/" className="btn-secondary" onClick={onSignIn}>
            Đăng nhập lại
          </Link>
        </div>
      )}
    </div>
  );
}

/**
 * SCR-IMPORT-01 Slice B3 (D39–D44): promotion section for one exact CarrierStatementImport.
 * - BLOCKED: shows a read-only notice with zero write controls.
 * - STAGED: offers an explicit button that opens PromoteStatementDialog (never fetches on mount).
 * Mount with `key={`${statement.id}:${statement.revision}`}` so switching revisions resets state.
 */
export function StatementPromotionSection({
  token,
  statement,
  onSignIn,
  embedded = false,
}: {
  token: string;
  statement: CarrierStatementImport;
  onSignIn: () => void;
  embedded?: boolean;
}) {
  const headingId = useId();
  const promo = useStatementPromotion(token, statement);
  const surfaceClass = embedded
    ? 'border-t border-(--border-subtle) pt-4 space-y-4 text-sm'
    : 'modern-card space-y-4 p-5 text-sm';

  if (statement.status !== 'STAGED') {
    return (
      <section
        aria-labelledby={headingId}
        data-testid="promotion-blocked-notice"
        className={
          embedded
            ? 'border-t border-(--border-subtle) pt-4 space-y-2 text-sm'
            : 'modern-card space-y-2 p-5 text-sm'
        }
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 id={headingId} className="text-base font-semibold">
            Chuyển thành lô đối soát
          </h3>
          <span className="badge-risk">Không thể chuyển</span>
        </div>
        <p className="text-(--text-secondary)">
          Bảng kê bản {statement.revision} đang ở trạng thái <strong>Bị chặn</strong> nên không có
          thao tác chuyển thành lô đối soát. Hãy sửa các dòng lỗi chặn hoặc lệch tổng lô rồi tải lên
          phiên bản mới.
        </p>
      </section>
    );
  }

  const promoted = promo.promotionOutcome?.kind === 'promoted' ? promo.promotionOutcome : null;
  const nonPromoted =
    promo.promotionOutcome && promo.promotionOutcome.kind !== 'promoted'
      ? promo.promotionOutcome
      : null;

  return (
    <section
      aria-labelledby={headingId}
      data-testid="statement-promotion-section"
      className={surfaceClass}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-1">
          <h3 id={headingId} className="text-base font-semibold">
            Chuyển bảng kê bản {statement.revision} thành lô đối soát
          </h3>
          <p className="text-(--text-secondary)">
            Đưa <span className="tabular-nums font-medium">{statement.batches.length}</span> lô và{' '}
            <span className="tabular-nums font-medium">{statement.line_count}</span> dòng vào một kỳ
            đối soát đang mở của tài khoản hãng này.
          </p>
        </div>
        {!promoted && !promo.promotionLocked && (
          <button
            type="button"
            data-testid="promotion-open-dialog"
            className="btn-secondary min-h-10 shrink-0"
            onClick={promo.openDialog}
          >
            Chọn kỳ &amp; chuyển đối soát
          </button>
        )}
      </div>

      {promoted && (
        <PromotionResultView
          data={promoted.data}
          replay={promoted.replay}
          periodRange={promo.promotedPeriodRange}
          correlationId={promoted.correlationId}
        />
      )}

      {!promo.dialogOpen && nonPromoted && (
        <PromotionStatusBanner outcome={nonPromoted} onSignIn={onSignIn} />
      )}

      {promo.dialogOpen && (
        <PromoteStatementDialog
          statement={statement}
          periodsLoading={promo.periodsLoading}
          periodsOutcome={promo.periodsOutcome}
          openPeriods={promo.openPeriods}
          closedPeriodsCount={promo.closedPeriodsCount}
          hasMorePeriods={promo.hasMorePeriods}
          manualMode={promo.manualMode}
          selectedPeriodId={promo.selectedPeriodId}
          manualPeriodId={promo.manualPeriodId}
          selectedPeriod={promo.selectedPeriod}
          activePeriodId={promo.activePeriodId}
          periodReady={promo.periodReady}
          confirmed={promo.confirmed}
          missingPeriod={promo.missingPeriod}
          missingConfirm={promo.missingConfirm}
          submitting={promo.submitting}
          promotionOutcome={promo.promotionOutcome}
          frozenPeriodId={promo.frozenPeriodId}
          promotionLocked={promo.promotionLocked}
          onSelectPeriod={promo.selectPeriod}
          onChangeManualPeriod={promo.changeManualPeriod}
          onReloadPeriods={promo.reloadPeriods}
          onLoadMorePeriods={promo.loadMorePeriods}
          onConfirmChange={promo.setConfirmChecked}
          onCancelUnknownRetry={promo.cancelUnknownRetry}
          onSubmit={promo.submitPromotion}
          onClose={promo.closeDialog}
          onSignIn={onSignIn}
        />
      )}
    </section>
  );
}
