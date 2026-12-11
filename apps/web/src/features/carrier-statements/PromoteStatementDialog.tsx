'use client';

import React from 'react';
import Link from 'next/link';
import type { CarrierStatementImport, SettlementPeriod } from '@shipde/contracts';
import { CorrelationId } from '@/components/notifications/StatePanels';
import { Sheet } from '@/components/ui/sheet';
import type { PeriodListOutcome, PromotionOutcome } from './promotion-api';
import { promotionFailureCopy } from './promotion-labels';
import { PromotionConfirmation } from './PromotionConfirmation';
import { PromotionPeriodPicker } from './PromotionPeriodPicker';

const TONE_CLASS = {
  warn: 'border-(--status-warn-border) bg-(--status-warn-bg) text-(--status-warn-text)',
  risk: 'border-(--status-risk-border) bg-(--status-risk-bg) text-(--status-risk-text)',
} as const;

export interface PromoteStatementDialogProps {
  statement: CarrierStatementImport;
  accountLabel?: string;
  periodsLoading: boolean;
  periodsOutcome: PeriodListOutcome | null;
  openPeriods: readonly SettlementPeriod[];
  closedPeriodsCount: number;
  hasMorePeriods: boolean;
  manualMode: boolean;
  selectedPeriodId: string;
  manualPeriodId: string;
  selectedPeriod: SettlementPeriod | null;
  activePeriodId: string;
  periodReady: boolean;
  confirmed: boolean;
  missingPeriod: boolean;
  missingConfirm: boolean;
  submitting: boolean;
  promotionOutcome: PromotionOutcome | null;
  frozenPeriodId: string | null;
  promotionLocked: boolean;
  onSelectPeriod: (periodId: string) => void;
  onChangeManualPeriod: (value: string) => void;
  onReloadPeriods: () => void;
  onLoadMorePeriods: () => void;
  onConfirmChange: (checked: boolean) => void;
  onCancelUnknownRetry: () => void;
  onSubmit: () => void;
  onClose: () => void;
  onSignIn: () => void;
}

/**
 * FEAT-IMP-04 Slice B3 (D41): explicit confirmation dialog body for promoting a STAGED carrier
 * statement into an OPEN audit period. Exported separately so SSR unit tests verify every state.
 */
export function PromoteStatementDialogBody({
  statement,
  accountLabel,
  periodsLoading,
  periodsOutcome,
  openPeriods,
  closedPeriodsCount,
  hasMorePeriods,
  manualMode,
  selectedPeriodId,
  manualPeriodId,
  selectedPeriod,
  activePeriodId,
  periodReady,
  confirmed,
  missingPeriod,
  missingConfirm,
  submitting,
  promotionOutcome,
  frozenPeriodId,
  promotionLocked,
  onSelectPeriod,
  onChangeManualPeriod,
  onReloadPeriods,
  onLoadMorePeriods,
  onConfirmChange,
  onCancelUnknownRetry,
  onSubmit,
  onClose,
  onSignIn,
}: PromoteStatementDialogProps) {
  const promoteFailure =
    promotionOutcome && promotionOutcome.kind !== 'promoted'
      ? promotionFailureCopy(promotionOutcome)
      : null;

  const isUnknownRetry = frozenPeriodId !== null && promotionOutcome?.kind === 'unknown';
  const sessionReplaced =
    periodsOutcome?.kind === 'replaced' || promotionOutcome?.kind === 'replaced';

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    onSubmit();
  };

  return (
    <form
      data-testid="statement-promotion-dialog"
      onSubmit={handleSubmit}
      className="flex flex-col text-sm text-(--text-primary)"
      noValidate
    >
      <div className="shell-command-results flex-1">
        <div className="space-y-4 p-3">
          <PromotionPeriodPicker
            periodsLoading={periodsLoading}
            periodsOutcome={periodsOutcome}
            openPeriods={openPeriods}
            closedPeriodsCount={closedPeriodsCount}
            hasMorePeriods={hasMorePeriods}
            manualMode={manualMode}
            selectedPeriodId={selectedPeriodId}
            manualPeriodId={manualPeriodId}
            missingPeriod={missingPeriod}
            submitting={submitting}
            frozenPeriodId={frozenPeriodId}
            promotionLocked={promotionLocked}
            onSelectPeriod={onSelectPeriod}
            onChangeManualPeriod={onChangeManualPeriod}
            onReloadPeriods={onReloadPeriods}
            onLoadMorePeriods={onLoadMorePeriods}
            onSignIn={onSignIn}
            isUnknownRetry={isUnknownRetry}
            sessionReplaced={sessionReplaced}
          />

          <PromotionConfirmation
            statement={statement}
            accountLabel={accountLabel}
            selectedPeriod={selectedPeriod}
            activePeriodId={activePeriodId}
            confirmed={confirmed}
            missingConfirm={missingConfirm}
            submitting={submitting}
            promotionLocked={promotionLocked}
            periodReady={periodReady}
            onConfirmChange={onConfirmChange}
            isUnknownRetry={isUnknownRetry}
            sessionReplaced={sessionReplaced}
          />

          {promoteFailure && promotionOutcome && promotionOutcome.kind !== 'promoted' && (
            <div
              role="alert"
              data-testid={
                promotionOutcome.kind === 'conflict'
                  ? `promotion-conflict-${promotionOutcome.conflictCode}`
                  : `promotion-${promotionOutcome.kind}`
              }
              className={`space-y-1.5 rounded-lg border p-3 ${TONE_CLASS[promoteFailure.tone]}`}
            >
              <p className="font-semibold">{promoteFailure.title}</p>
              <p>{promoteFailure.detail}</p>
              <CorrelationId disclosure value={promotionOutcome.correlationId} />
              {promotionOutcome.kind === 'session' && (
                <div className="pt-1">
                  <Link href="/" className="btn-secondary" onClick={onSignIn}>
                    Đăng nhập lại
                  </Link>
                </div>
              )}
              {promotionOutcome.kind === 'conflict' &&
                promotionOutcome.conflictCode === 'PERIOD_CLOSED' && (
                  <div className="pt-1">
                    <Link
                      href="/reconciliation/settlement-periods"
                      className="font-semibold underline"
                    >
                      Mở quản lý kỳ đối soát
                    </Link>
                  </div>
                )}
              {(promotionOutcome.kind === 'identity-mismatch' ||
                promotionOutcome.kind === 'unknown') && (
                <div className="pt-1">
                  <Link
                    href="/reconciliation/settlement-batches"
                    className="font-semibold underline"
                  >
                    Kiểm tra danh sách lô đối soát
                  </Link>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      <div className="flex shrink-0 flex-wrap justify-end gap-2 border-t border-(--border-subtle) bg-(--bg-card) px-5 py-3">
        <button
          type="button"
          data-testid="promotion-dialog-cancel"
          className="btn-secondary min-h-10"
          disabled={submitting}
          onClick={onClose}
        >
          Đóng
        </button>
        {isUnknownRetry && (
          <button
            type="button"
            data-testid="promotion-unknown-reset"
            className="btn-secondary min-h-10"
            disabled={submitting}
            onClick={onCancelUnknownRetry}
          >
            Hủy thử lại
          </button>
        )}
        {!promotionLocked && !sessionReplaced && promotionOutcome?.kind !== 'identity-mismatch' && (
          <button
            type="submit"
            data-testid="promotion-confirm-submit"
            className="btn-primary min-h-10"
            disabled={submitting || periodsLoading || !periodReady}
          >
            {submitting
              ? 'Đang chuyển đối soát…'
              : isUnknownRetry
                ? 'Kiểm tra lại cùng kỳ đã gửi'
                : 'Xác nhận chuyển thành lô đối soát'}
          </button>
        )}
      </div>
    </form>
  );
}

/** Modal `<Sheet>` wrapper for promoting one exact STAGED carrier statement revision. */
export function PromoteStatementDialog(props: PromoteStatementDialogProps) {
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open && !props.submitting) props.onClose();
      }}
      title={`Chuyển bảng kê bản ${props.statement.revision} thành lô đối soát`}
      variant="command"
    >
      <PromoteStatementDialogBody {...props} />
    </Sheet>
  );
}
