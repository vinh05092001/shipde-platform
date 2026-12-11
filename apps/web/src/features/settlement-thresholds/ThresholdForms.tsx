'use client';

import { CorrelationId } from '@/components/notifications/StatePanels';
import { EmptyState } from '@/components/ui/EmptyState';
import { SectionCard } from '@/components/ui/SectionCard';
import type { AccountOptionsState } from '@/features/carriers/accounts/CarrierAccountPicker';
import { formatVnd } from '@/features/finding-cases/case-labels';
import { INPUT, LABEL, ThresholdAccountField } from './ThresholdAccountField';
import type { useThresholdActions } from './useThresholdActions';
import type { useThresholdLookup } from './useThresholdLookup';

export function ThresholdForms({
  accounts,
  actions,
  lookup,
}: {
  accounts: AccountOptionsState;
  actions: ReturnType<typeof useThresholdActions>;
  lookup: ReturnType<typeof useThresholdLookup>;
}) {
  const {
    carrierAccountId,
    setCarrierAccountId,
    minimumRemittanceVnd,
    setMinimumRemittanceVnd,
    sourceReference,
    setSourceReference,
    effectiveFrom,
    setEffectiveFrom,
    createError,
    busyAction,
    handleCreateSubmit,
  } = actions;
  const {
    effAccountId,
    setEffAccountId,
    effDate,
    setEffDate,
    effValidation,
    effectiveState,
    handleEffectiveLookup,
  } = lookup;
  return (
    <div className="grid items-start gap-4 lg:grid-cols-2">
      <SectionCard
        title="Tạo bản nháp"
        description="Bản nháp chỉ có hiệu lực khi người khác phê duyệt."
      >
        <form onSubmit={handleCreateSubmit} className="space-y-3" noValidate>
          <div>
            <label htmlFor="threshold-account-id" className={LABEL}>
              Tài khoản hãng
            </label>
            <ThresholdAccountField
              state={accounts}
              id="threshold-account-id"
              value={carrierAccountId}
              onChange={setCarrierAccountId}
            />
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="threshold-amount-vnd" className={LABEL}>
                Ngưỡng (₫)
              </label>
              <input
                id="threshold-amount-vnd"
                type="text"
                inputMode="numeric"
                value={minimumRemittanceVnd}
                onChange={(e) => setMinimumRemittanceVnd(e.target.value)}
                className={`${INPUT} text-right tabular-nums`}
              />
            </div>

            <div>
              <label htmlFor="threshold-effective-from" className={LABEL}>
                Hiệu lực từ
              </label>
              <input
                id="threshold-effective-from"
                type="text"
                value={effectiveFrom}
                onChange={(e) => setEffectiveFrom(e.target.value)}
                className={`${INPUT} tabular-nums`}
              />
            </div>
          </div>

          <div>
            <label htmlFor="threshold-source-ref" className={LABEL}>
              Điều khoản HĐ
            </label>
            <input
              id="threshold-source-ref"
              type="text"
              value={sourceReference}
              onChange={(e) => setSourceReference(e.target.value)}
              placeholder="Ví dụ: Phụ lục 02 Điều 4.1 HĐ GHN-2026"
              className={INPUT}
            />
          </div>

          {createError ? (
            <p role="alert" className="text-sm font-medium text-(--status-risk-text)">
              {createError}
            </p>
          ) : null}

          <button type="submit" disabled={busyAction} className="btn-primary">
            Lưu bản nháp
          </button>
        </form>
      </SectionCard>

      <SectionCard
        title="Ngưỡng hiệu lực"
        description="Xem phiên bản đã duyệt gần nhất có hiệu lực vào ngày tra cứu."
      >
        <form onSubmit={handleEffectiveLookup} className="space-y-3" noValidate>
          <div>
            <label htmlFor="effective-account-id" className={LABEL}>
              Tài khoản tra cứu
            </label>
            <ThresholdAccountField
              state={accounts}
              id="effective-account-id"
              value={effAccountId}
              onChange={setEffAccountId}
            />
          </div>
          <div>
            <label htmlFor="effective-on-date" className={LABEL}>
              Ngày áp dụng
            </label>
            <input
              id="effective-on-date"
              type="text"
              value={effDate}
              onChange={(e) => setEffDate(e.target.value)}
              className={`${INPUT} tabular-nums`}
            />
          </div>
          {effValidation ? (
            <p role="alert" className="text-sm font-medium text-(--status-risk-text)">
              {effValidation}
            </p>
          ) : null}
          <button
            type="submit"
            disabled={effectiveState.kind === 'loading'}
            className="btn-secondary"
          >
            Tra cứu ngưỡng
          </button>
        </form>

        {effectiveState.kind === 'result' &&
          (effectiveState.item ? (
            <div className="mt-4 border-t border-(--border-subtle) pt-3 text-sm">
              <p className="font-semibold">
                Đang áp dụng v{effectiveState.item.version}:{' '}
                <span className="tabular-nums">
                  {formatVnd(effectiveState.item.minimum_remittance_vnd)}
                </span>
              </p>
              <p
                className="clamp-2 wrap-anywhere text-xs text-(--text-secondary)"
                title={`Từ ${effectiveState.item.effective_from} · ${effectiveState.item.source_reference}`}
              >
                Từ {effectiveState.item.effective_from} · {effectiveState.item.source_reference}
              </p>
            </div>
          ) : (
            <EmptyState
              variant="plain"
              title={`Chưa có ngưỡng hiệu lực ngày ${effectiveState.onDate}.`}
            />
          ))}
        {effectiveState.kind === 'error' && (
          <>
            <EmptyState kind="error" variant="plain" title={effectiveState.message} />
            <CorrelationId disclosure value={effectiveState.correlationId} />
          </>
        )}
      </SectionCard>
    </div>
  );
}
