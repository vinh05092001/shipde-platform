'use client';

import React, { useEffect } from 'react';
import type { ClaimEvidenceItem } from '@shipde/contracts';
import { CorrelationId, LoadingPanel } from '@/components/notifications/StatePanels';
import { EVIDENCE_LABEL } from '../claim-policies/labels';
import { formatVietnamTime } from '../exceptions/timestamp';
import type { DecodedEvidence } from './evidence-decode';
import { EVIDENCE_MESSAGES, itemNote, sourceLine, verdictLine } from './evidence-view';
import { useClaimEvidence } from './useClaimEvidence';

const TONE = {
  ok: 'border-(--status-ok-border) bg-(--status-ok-bg) text-(--status-ok-text)',
  info: 'border-(--status-info-border) bg-(--status-info-bg) text-(--status-info-text)',
  warn: 'border-(--status-warn-border) bg-(--status-warn-bg) text-(--status-warn-text)',
  risk: 'border-(--status-risk-border) bg-(--status-risk-bg) text-(--status-risk-text)',
};

/** SCR-CASE-01 evidence section (FEAT-CLM-02 Slice B, D11-D14): read-only checklist and verdict. */
export function ClaimEvidencePanel({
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
  const { outcome, loading, reload } = useClaimEvidence(token, claimId, onSessionInvalid);
  const kind = outcome?.kind;
  useEffect(() => {
    if (kind) onForbidden?.(kind === 'forbidden');
  }, [kind, onForbidden]);
  const message = kind && kind !== 'loaded' && kind !== 'session' ? EVIDENCE_MESSAGES[kind] : null;
  return (
    <section aria-labelledby="claim-evidence-title" className="modern-card space-y-3 p-5 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="claim-evidence-title" className="text-lg font-semibold">
          Bằng chứng khiếu nại
        </h2>
        {(kind === 'loaded' || message?.canReload) && (
          <button type="button" className="btn-secondary" disabled={loading} onClick={reload}>
            {loading ? 'Đang tải…' : 'Tải lại'}
          </button>
        )}
      </div>
      {loading && !outcome && <LoadingPanel label="Đang tải bằng chứng khiếu nại" />}
      {message && outcome && (
        <div
          role="alert"
          data-testid={`claim-evidence-${outcome.kind}`}
          className={`space-y-1 rounded-lg border p-3 ${TONE[message.tone]}`}
        >
          <p className="font-semibold">{message.title}</p>
          <p>{message.detail}</p>
          <CorrelationId value={outcome.correlationId} />
        </div>
      )}
      {outcome?.evidence && <EvidenceDetails evidence={outcome.evidence} />}
    </section>
  );
}

function EvidenceDetails({ evidence }: { evidence: DecodedEvidence }) {
  const { checklist, evaluatedAt } = evidence;
  const verdict = verdictLine(checklist.completeness);
  return (
    <div data-testid="claim-evidence-loaded" className="space-y-3">
      <div
        role="status"
        data-testid={`claim-evidence-verdict-${checklist.completeness.verdict}`}
        className={`space-y-1 rounded-lg border p-3 ${TONE[verdict.tone]}`}
      >
        <p className="font-semibold">{verdict.title}</p>
        <p>{verdict.detail}</p>
      </div>
      {checklist.available_count === 0 && (
        <p className="text-(--text-secondary)">
          Chưa có bằng chứng nào được lưu cho khiếu nại này.
        </p>
      )}
      <ul className="space-y-2">
        {checklist.items.map((item) => (
          <EvidenceItemRow key={item.code} item={item} />
        ))}
      </ul>
      <p className="text-xs text-(--text-secondary)">
        Danh sách tại {formatVietnamTime(evaluatedAt)}. Chỉ hiện loại, mã và thời điểm của bản ghi.
      </p>
    </div>
  );
}

function EvidenceItemRow({ item }: { item: ClaimEvidenceItem }) {
  const note = itemNote(item);
  return (
    <li
      data-testid={`claim-evidence-item-${item.code}`}
      className="space-y-1 rounded-lg border border-(--border-subtle) p-3"
    >
      <div className="flex flex-wrap items-center gap-2">
        <p className="font-medium">{EVIDENCE_LABEL[item.code]}</p>
        {item.required && <span className="badge-info">Bắt buộc</span>}
        <span className={item.available ? 'badge-ok' : 'badge-warn'}>
          {item.available ? 'Đã có' : 'Chưa có'}
        </span>
      </div>
      {item.sources.length > 0 && (
        <ul className="space-y-0.5 text-xs">
          {item.sources.map((source) => (
            <li key={`${source.kind}:${source.ref_id}`} className="break-all">
              {sourceLine(source)}
            </li>
          ))}
        </ul>
      )}
      {note && <p className="text-xs text-(--text-secondary)">{note}</p>}
    </li>
  );
}
