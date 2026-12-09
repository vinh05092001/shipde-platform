'use client';

import React, { useEffect } from 'react';
import type { ClaimTracking } from '@shipde/contracts';
import { CorrelationId, LoadingPanel } from '@/components/notifications/StatePanels';
import { formatVietnamTime } from '../exceptions/timestamp';
import {
  STATUS_LABEL,
  TRACKING_MESSAGES,
  agingLine,
  eventLines,
  formatVnd,
  unpaidLine,
} from './tracking-view';
import { RecordOutcomeNotice, RecordStepForms } from './RecordStepForms';
import { useClaimTracking } from './useClaimTracking';
import { useRecordStep } from './useRecordStep';

const TONE = {
  warn: 'border-(--status-warn-border) bg-(--status-warn-bg) text-(--status-warn-text)',
  risk: 'border-(--status-risk-border) bg-(--status-risk-bg) text-(--status-risk-text)',
};

/** SCR-CASE-01 tracking section: the read (FEAT-CLM-04 Slice B1, D14-D17) and record (B2, D18-D20). */
export function ClaimTrackingPanel({
  token,
  claimId,
  onSessionInvalid,
  onForbidden,
}: {
  token: string;
  claimId: string;
  onSessionInvalid: (correlationId: string) => void;
  /** Told when the read answers 403, so the case screen can hide actions it cannot take. */
  onForbidden?: (forbidden: boolean) => void;
}) {
  const { outcome, loading, reload } = useClaimTracking(token, claimId, onSessionInvalid);
  const readKind = outcome?.kind;
  useEffect(() => {
    if (readKind) onForbidden?.(readKind === 'forbidden');
  }, [readKind, onForbidden]);
  // Lives here, not in the loaded details, so its answer survives a re-read that fails (D20).
  const record = useRecordStep(token, claimId, reload, onSessionInvalid);
  const kind = outcome?.kind;
  const message = kind && kind !== 'loaded' && kind !== 'session' ? TRACKING_MESSAGES[kind] : null;
  return (
    <section aria-labelledby="claim-tracking-title" className="modern-card space-y-3 p-5 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="claim-tracking-title" className="text-lg font-semibold">
          Theo dõi với hãng
        </h2>
        {(kind === 'loaded' || message?.canReload) && (
          <button type="button" className="btn-secondary" disabled={loading} onClick={reload}>
            {loading ? 'Đang tải…' : 'Tải lại'}
          </button>
        )}
      </div>
      {loading && !outcome && <LoadingPanel label="Đang tải theo dõi khiếu nại" />}
      {message && outcome && (
        <div
          role="alert"
          data-testid={`claim-tracking-${outcome.kind}`}
          className={`space-y-1 rounded-lg border p-3 ${TONE[message.tone]}`}
        >
          <p className="font-semibold">{message.title}</p>
          <p>{message.detail}</p>
          <CorrelationId value={outcome.correlationId} />
        </div>
      )}
      <RecordOutcomeNotice record={record} />
      {outcome?.tracking && <TrackingDetails tracking={outcome.tracking} />}
      {outcome?.tracking && (
        <RecordStepForms tracking={outcome.tracking} record={record} reading={loading} />
      )}
    </section>
  );
}

function TrackingDetails({ tracking }: { tracking: ClaimTracking }) {
  const unpaid = unpaidLine(tracking.accepted_unpaid);
  return (
    <div data-testid="claim-tracking-loaded" className="space-y-3">
      <dl className="grid gap-x-4 gap-y-1 sm:grid-cols-2">
        <dt className="text-(--text-secondary)">Trạng thái</dt>
        <dd className="font-medium">{STATUS_LABEL[tracking.claim_status]}</dd>
        <dt className="text-(--text-secondary)">Mã khiếu nại của hãng</dt>
        <dd className="font-mono break-all">{tracking.carrier_reference ?? 'Chưa ghi nhận'}</dd>
        <dt className="text-(--text-secondary)">Số tiền yêu cầu</dt>
        <dd>{formatVnd(tracking.requested_amount)}</dd>
        <dt className="text-(--text-secondary)">Hãng chấp nhận</dt>
        <dd>{formatVnd(tracking.accepted_amount)}</dd>
        <dt className="text-(--text-secondary)">Đã nhận về</dt>
        <dd>{formatVnd(tracking.recovered_amount)}</dd>
        <dt className="text-(--text-secondary)">Kể từ khi gửi</dt>
        <dd>{agingLine(tracking.submitted_at, tracking.days_since_submission)}</dd>
        <dt className="text-(--text-secondary)">Kể từ phản hồi gần nhất</dt>
        <dd>{agingLine(tracking.last_response_at, tracking.days_since_last_response)}</dd>
      </dl>
      {unpaid && (
        <p
          role="status"
          data-testid="claim-tracking-unpaid"
          className={`rounded-lg border p-3 ${TONE.warn}`}
        >
          {unpaid}
        </p>
      )}
      <h3 className="font-semibold">Các bước đã ghi nhận</h3>
      {tracking.events.length === 0 ? (
        <p className="text-(--text-secondary)">Chưa có bước nào được ghi nhận.</p>
      ) : (
        <ol className="space-y-2">
          {tracking.events.map((event) => {
            const { title, detail } = eventLines(event);
            return (
              <li key={event.event_id} className="rounded-lg border border-(--border-subtle) p-3">
                <p className="font-medium">{title}</p>
                <p className="text-xs text-(--text-secondary)">
                  {formatVietnamTime(event.recorded_at)}
                </p>
                <p className="break-all">{detail}</p>
              </li>
            );
          })}
        </ol>
      )}
      {tracking.events_truncated && (
        <p className="text-(--status-warn-text)">
          Chỉ hiện 200 bước đầu tiên; khiếu nại này có thêm bước chưa hiện.
        </p>
      )}
      <p className="text-xs text-(--text-secondary)">
        Số liệu tại {formatVietnamTime(tracking.as_of)}. Số tiền hãng chấp nhận và số tiền đã nhận
        được ghi riêng.
      </p>
    </div>
  );
}
