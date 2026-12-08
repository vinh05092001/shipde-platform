'use client';

import React, { useState } from 'react';
import type { ClaimTracking } from '@shipde/contracts';
import { CorrelationId } from '@/components/notifications/StatePanels';
import { Sheet } from '@/components/ui/sheet';
import type { RecordOutcome } from './record-step-api';
import {
  RECORD_MESSAGES,
  REPLACED_SENT,
  STEP_LABEL,
  draftCommand,
  offeredSteps,
  recordLocked,
  type StepDraft,
  type StepKind,
} from './record-view';
import { formatVnd } from './tracking-view';
import type { useRecordStep } from './useRecordStep';

const TONE = {
  ok: 'border-(--status-ok-border) bg-(--status-ok-bg) text-(--status-ok-text)',
  warn: 'border-(--status-warn-border) bg-(--status-warn-bg) text-(--status-warn-text)',
  risk: 'border-(--status-risk-border) bg-(--status-risk-bg) text-(--status-risk-text)',
};
const OUTCOMES = [
  ['ACCEPTED_FULL', 'Hãng chấp nhận toàn bộ số tiền yêu cầu'],
  ['ACCEPTED_PARTIAL', 'Hãng chấp nhận một phần'],
  ['REJECTED', 'Hãng từ chối'],
] as const;

type RecordApi = ReturnType<typeof useRecordStep>;

/** The last record answer, with its lookup code; server text is never shown (D20). */
export function RecordOutcomeNotice({ record }: { record: RecordApi }) {
  const { outcome } = record;
  if (!outcome || outcome.kind === 'session') return null;
  const [tone, title, detail] = RECORD_MESSAGES[outcome.kind];
  return (
    <div
      role={outcome.kind === 'recorded' ? 'status' : 'alert'}
      data-testid={`claim-record-${outcome.kind}`}
      className={`space-y-1 rounded-lg border p-3 ${TONE[tone]}`}
    >
      <p className="font-semibold">{title}</p>
      {outcome.replayed && <p>Bước này đã được ghi nhận từ lần gửi trước; không ghi lại.</p>}
      <p>{detail}</p>
      {outcome.kind === 'replaced' && outcome.sent && <p>{REPLACED_SENT}</p>}
      <CorrelationId value={outcome.correlationId} />
      {outcome.kind === 'unknown' && record.key !== null && !record.sending && (
        <button type="button" className="btn-primary" onClick={record.retry}>
          Thử lại
        </button>
      )}
    </div>
  );
}

/** SCR-CASE-01 tracking section, record part (FEAT-CLM-04 Slice B2, D18-D20). */
export function RecordStepForms({
  tracking,
  record,
  reading,
}: {
  tracking: ClaimTracking;
  record: RecordApi;
  /** The timeline is being re-read: the offered steps may be stale. */
  reading: boolean;
}) {
  // Before its confirm the dialog stays open while the outcome it opened with is shown; after it,
  // only while its own request (attempt `sent`) is in flight, so an answer or a retry closes it.
  const [dialog, setDialog] = useState<{
    draft: StepDraft;
    openedWith: RecordOutcome | null;
    sent?: number;
  }>();
  const [error, setError] = useState<string | null>(null);
  const steps = offeredSteps(tracking);
  const locked = recordLocked(record) || reading;
  const open =
    !!dialog &&
    (dialog.sent === undefined
      ? !record.sending && dialog.openedWith === record.outcome
      : record.sending && record.attempt === dialog.sent);
  const draft = dialog?.draft;

  const start = (kind: StepKind) => {
    setError(null);
    const fresh: StepDraft = { kind, reference: '', outcome: 'ACCEPTED_FULL', amount: '' };
    setDialog({ draft: fresh, openedWith: record.outcome });
  };
  const edit = (change: Partial<StepDraft>) =>
    setDialog((d) => d && { ...d, draft: { ...d.draft, ...change } });
  const onConfirm = (event: React.FormEvent) => {
    event.preventDefault();
    if (!draft || record.sending || record.key !== null) return;
    const result = draftCommand(draft, tracking.requested_amount);
    if ('error' in result) return setError(result.error);
    setError(null);
    setDialog((d) => d && { ...d, sent: record.attempt + 1 });
    record.confirm(result.command);
  };

  return (
    <div className="space-y-2" data-testid="claim-record">
      <h3 className="font-semibold">Ghi nhận bước mới</h3>
      {steps.length === 0 ? (
        <p className="text-(--text-secondary)">
          Trạng thái hiện tại không cho phép ghi nhận bước nào.
        </p>
      ) : (
        <div className="flex flex-wrap gap-2">
          {steps.map((kind) => (
            <button
              key={kind}
              type="button"
              className="btn-secondary"
              disabled={locked}
              onClick={() => start(kind)}
            >
              {STEP_LABEL[kind]}
            </button>
          ))}
        </div>
      )}
      <Sheet
        open={open}
        onOpenChange={(next) => {
          if (!next && !record.sending) setDialog(undefined);
        }}
        title={draft ? STEP_LABEL[draft.kind] : ''}
        variant="command"
      >
        {draft && (
          <form onSubmit={onConfirm} className="space-y-4 p-4 text-sm" noValidate>
            <dl className="grid gap-x-4 gap-y-1 sm:grid-cols-2">
              <dt className="text-(--text-secondary)">Số tiền yêu cầu</dt>
              <dd>{formatVnd(tracking.requested_amount)}</dd>
              <dt className="text-(--text-secondary)">Hãng đã chấp nhận</dt>
              <dd>{formatVnd(tracking.accepted_amount)}</dd>
            </dl>
            {draft.kind === 'CARRIER_REFERENCE' && (
              <label className="block space-y-1">
                <span>Mã khiếu nại hãng cấp</span>
                <input
                  className="input w-full font-mono"
                  value={draft.reference}
                  maxLength={64}
                  disabled={record.sending}
                  onChange={(e) => edit({ reference: e.target.value })}
                />
              </label>
            )}
            {draft.kind === 'CARRIER_RESPONSE' && (
              <fieldset className="space-y-2" disabled={record.sending}>
                <legend>Kết quả hãng trả lời</legend>
                {OUTCOMES.map(([value, label]) => (
                  <label key={value} className="flex items-center gap-2">
                    <input
                      type="radio"
                      name="claim-outcome"
                      checked={draft.outcome === value}
                      onChange={() => edit({ outcome: value })}
                    />
                    {label}
                  </label>
                ))}
                {draft.outcome === 'ACCEPTED_PARTIAL' && (
                  <label className="block space-y-1">
                    <span>Tổng số tiền hãng chấp nhận (VND, số nguyên)</span>
                    <input
                      className="input w-full"
                      inputMode="numeric"
                      value={draft.amount}
                      onChange={(e) => edit({ amount: e.target.value })}
                    />
                  </label>
                )}
              </fieldset>
            )}
            {draft.kind === 'SUPPLEMENT' && (
              <p>Khiếu nại quay lại trạng thái đã gửi, với cùng mã của hãng.</p>
            )}
            <p className="text-(--text-secondary)">
              Bước được ghi một lần và không sửa được. Ship Dễ không gửi gì cho hãng vận chuyển.
            </p>
            {error && (
              <p role="alert" className="text-(--status-risk-text)">
                {error}
              </p>
            )}
            <div className="flex flex-wrap justify-end gap-2">
              <button
                type="button"
                className="btn-secondary"
                disabled={record.sending}
                onClick={() => setDialog(undefined)}
              >
                Huỷ
              </button>
              <button type="submit" className="btn-primary" aria-disabled={record.sending}>
                {record.sending ? 'Đang ghi nhận…' : 'Xác nhận ghi nhận'}
              </button>
            </div>
          </form>
        )}
      </Sheet>
    </div>
  );
}
