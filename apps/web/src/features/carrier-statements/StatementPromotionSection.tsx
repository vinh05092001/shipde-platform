'use client';

import React, { useId } from 'react';
import Link from 'next/link';
import type { CarrierStatementImport } from '@shipde/contracts';
import { Lock, ShieldAlert } from 'lucide-react';
import { CorrelationId } from '@/components/notifications/StatePanels';
import { PromotionResultView } from './PromotionResultView';
import { PromoteStatementDialog } from './PromoteStatementDialog';
import { type PromotionOutcome } from './promotion-api';
import { promotionFailureCopy } from './promotion-labels';
import { useStatementPromotion } from './useStatementPromotion';

export { PromotionResultView } from './PromotionResultView';

const TONE_CLASS = {
  warn: 'border-(--status-warn-border) bg-(--status-warn-bg) text-(--status-warn-text)',
  risk: 'border-(--status-risk-border) bg-(--status-risk-bg) text-(--status-risk-text)',
} as const;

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

type PromotionSectionProps = {
  statement: CarrierStatementImport;
  accountLabel?: string;
  onSignIn: () => void;
  embedded?: boolean;
};

/**
 * SCR-IMPORT-01 Slice B3 (D39–D44): promotion section for one exact CarrierStatementImport.
 * - BLOCKED: shows a read-only notice with zero write controls.
 * - STAGED: offers an explicit button that opens PromoteStatementDialog (never fetches on mount).
 * Mount with `key={`${statement.id}:${statement.revision}`}` so switching revisions resets state.
 */
export function StatementPromotionSection({
  token,
  ...props
}: PromotionSectionProps & { token: string }) {
  const promo = useStatementPromotion(token, props.statement);
  return <StatementPromotionView {...props} promo={promo} />;
}

export function StatementPromotionView({
  statement,
  accountLabel,
  onSignIn,
  embedded = false,
  promo,
}: PromotionSectionProps & { promo: ReturnType<typeof useStatementPromotion> }) {
  const headingId = useId();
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
          fileName={statement.file_name}
          correlationId={promoted.correlationId}
        />
      )}

      {!promo.dialogOpen && nonPromoted && (
        <PromotionStatusBanner outcome={nonPromoted} onSignIn={onSignIn} />
      )}

      {promo.dialogOpen && (
        <PromoteStatementDialog
          statement={statement}
          accountLabel={accountLabel}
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
