'use client';

import { RefreshCw, Send } from 'lucide-react';
import React, { useState } from 'react';
import { CorrelationId } from '@/components/notifications/StatePanels';
import { EmptyState, type EmptyStateKind } from '@/components/ui/EmptyState';
import { SectionCard } from '@/components/ui/SectionCard';
import { StatusBadge } from '@/components/ui/StatusBadge';
import { Sheet } from '@/components/ui/sheet';
import { formatVietnamTime } from '../exceptions/timestamp';
import type { SubmitKind, SubmitOutcome } from './submit-claim-api';
import { submitView } from './submit-view';
import { useClaimSubmit } from './useClaimSubmit';
import { useCapability } from '../shop-entitlements/shop-entitlements';
import { capabilityOffMessage } from '../shop-entitlements/capability-off';

const TITLE = 'Xác nhận gửi khiếu nại';
const CLOSED = Symbol('closed');
const OUTCOME_PANELS: Partial<Record<SubmitKind, EmptyStateKind>> = {
  expired: 'error',
  'deadline-unset': 'error',
  incomplete: 'error',
  policy: 'error',
  evidence: 'error',
  rejected: 'error',
  forbidden: 'forbidden',
  'capability-off': 'forbidden',
  'not-found': 'filtered',
  unknown: 'error',
};

/** SCR-CASE-01 submission section: the confirm dialog and every outcome (FEAT-CLM-03 Slice B). */
export function ClaimSubmitPanel({
  token,
  claimId,
  onSessionInvalid,
}: {
  token: string;
  claimId: string;
  onSessionInvalid: (correlationId: string) => void;
}) {
  const submit = useClaimSubmit(token, claimId, onSessionInvalid);
  const view = submitView(submit);
  // The outcome shown when the dialog opened, or CLOSED. Any later answer is a new outcome, so the
  // dialog closes by itself and the answer shows in the section.
  const [openedWith, setOpenedWith] = useState<SubmitOutcome | null | typeof CLOSED>(CLOSED);
  const [attested, setAttested] = useState(false);
  const [missing, setMissing] = useState(false);
  const { outcome, sending } = submit;
  const outcomePanel = outcome ? OUTCOME_PANELS[outcome.kind] : undefined;
  // FEAT-ADM-06: reading the claim stays allowed; only a new submission is hidden.
  const claimsOn = useCapability('CLAIMS');
  const open = openedWith !== CLOSED && (sending || (openedWith === outcome && view.canConfirm));

  const close = () => {
    setOpenedWith(CLOSED);
    setMissing(false);
  };
  const onConfirm = (event: React.FormEvent) => {
    event.preventDefault();
    if (!view.canConfirm) return;
    if (!attested) {
      setMissing(true);
      return;
    }
    submit.confirm();
  };

  return (
    <SectionCard title="Gửi khiếu nại" icon={Send}>
      <div className="space-y-3 text-sm">
        <p className="text-(--text-secondary)">
          Khi xác nhận, Ship Dễ ghi nhận khiếu nại là đã gửi đúng một lần. Chưa có kết nối gửi khiếu
          nại tự động, nên bạn vẫn cần nộp khiếu nại cho hãng vận chuyển theo cách thủ công.
        </p>
        {sending && (
          <p role="status" data-testid="claim-submit-pending" className="text-(--status-warn-text)">
            Đang gửi khiếu nại… Không đóng trang cho đến khi có kết quả.
          </p>
        )}
        {outcome && view.title && (
          <div
            role={
              outcome.kind === 'submitted'
                ? 'status'
                : outcomePanel === 'error'
                  ? undefined
                  : 'alert'
            }
            data-testid={`claim-submit-${outcome.kind}`}
            className={
              outcomePanel ? undefined : 'space-y-2 rounded-lg border border-(--border-subtle) p-3'
            }
          >
            {outcomePanel ? (
              <EmptyState
                kind={outcomePanel}
                variant="plain"
                title={view.title}
                description={view.detail}
                details={
                  outcome.correlationId ? (
                    <>
                      Mã tra cứu: <code className="break-all">{outcome.correlationId}</code>
                    </>
                  ) : undefined
                }
              />
            ) : (
              <>
                <StatusBadge label={view.title} tone={view.tone ?? 'neutral'} />
                {outcome.submission && (
                  <p className="tabular-nums">
                    Thời điểm ghi nhận: {formatVietnamTime(outcome.submission.submitted_at)}
                  </p>
                )}
                {outcome.replayed && (
                  <p>Khiếu nại đã được ghi nhận từ lần gửi trước; không gửi lại.</p>
                )}
                <p className="text-(--text-secondary)">{view.detail}</p>
                <CorrelationId disclosure value={outcome.correlationId} />
              </>
            )}
          </div>
        )}
        {!claimsOn && view.canConfirm && (
          <p data-testid="claim-submit-disabled" className="text-(--text-secondary)">
            {capabilityOffMessage('CLAIMS')}
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          {claimsOn && view.canConfirm && (
            <button type="button" className="btn-secondary" onClick={() => setOpenedWith(outcome)}>
              <Send aria-hidden="true" size={16} /> Gửi khiếu nại
            </button>
          )}
          {view.canRetry && (
            <button type="button" className="btn-secondary" onClick={submit.retry}>
              <RefreshCw aria-hidden="true" size={16} /> Thử lại
            </button>
          )}
        </div>
        <Sheet
          open={open}
          onOpenChange={(next) => {
            if (!next) close();
          }}
          title={TITLE}
          variant="command"
        >
          <form onSubmit={onConfirm} className="space-y-4 p-4 text-sm" noValidate>
            <details className="text-meta text-(--text-muted)">
              <summary className="cursor-pointer">Chi tiết kỹ thuật</summary>
              <p>
                Mã khiếu nại: <code className="break-all">{claimId}</code>
              </p>
            </details>
            <ul className="list-disc space-y-1 pl-5">
              <li>Khiếu nại chuyển sang trạng thái đã gửi và không thể gửi lại.</li>
              <li>
                Ship Dễ không gửi gì cho hãng vận chuyển; bạn nộp khiếu nại cho hãng thủ công.
              </li>
            </ul>
            <label className="flex items-start gap-3">
              <input
                type="checkbox"
                className="mt-1 h-4 w-4 shrink-0"
                checked={attested}
                disabled={sending}
                onChange={(event) => setAttested(event.target.checked)}
              />
              Tôi đã kiểm tra bằng chứng và chính sách khiếu nại của hãng cho khiếu nại này.
            </label>
            {missing && !attested && (
              <p role="alert" className="text-(--status-risk-text)">
                Hãy xác nhận bạn đã kiểm tra bằng chứng và chính sách trước khi gửi.
              </p>
            )}
            <div className="flex flex-wrap justify-end gap-2">
              <button type="button" className="btn-secondary" onClick={close}>
                Huỷ
              </button>
              <button type="submit" className="btn-primary" aria-disabled={sending || !attested}>
                {sending ? 'Đang gửi…' : 'Xác nhận gửi'}
              </button>
            </div>
          </form>
        </Sheet>
      </div>
    </SectionCard>
  );
}
