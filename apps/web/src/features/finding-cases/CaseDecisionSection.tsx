'use client';

import React, { useCallback, useState } from 'react';
import type { FindingCase } from '@shipde/contracts';
import { CorrelationId } from '@/components/notifications/StatePanels';
import { useAuth } from '@/context/AuthContext';
import { screenOwner } from '../claim-policies/session-request';
import { CASE_STATE_LABEL } from './case-labels';
import {
  decisionNotice,
  decisionsFrom,
  noDecisionReason,
  requestDecision,
  type Decision,
  type DecisionOutcome,
  type Tone,
} from './case-decisions';
import { publishCaseOutcome } from './case-updates';
import { requestCase, type CaseOutcome } from './finding-case-api';

const TONE: Record<Tone, string> = {
  ok: 'border-(--status-ok-border) bg-(--status-ok-bg) text-(--status-ok-text)',
  warn: 'border-(--status-warn-border) bg-(--status-warn-bg) text-(--status-warn-text)',
  risk: 'border-(--status-risk-border) bg-(--status-risk-bg) text-(--status-risk-text)',
};

// Findings with a decision in flight in this tab. Checked and set synchronously, so a second
// press sends nothing before React re-renders, even from a remounted section (D10).
const deciding = new Set<string>();
const never = () => new AbortController().signal;
/** Decision outcomes the panel applies like a read; the others stay in this section. */
const PANEL_KINDS: ReadonlySet<DecisionOutcome['kind']> = new Set(['case', 'session', 'replaced']);

interface Last {
  decision: Decision;
  outcome: DecisionOutcome;
}

function DecisionNotice({ last, onRetry }: { last: Last; onRetry: () => void }) {
  const notice = decisionNotice(last.outcome, last.decision.to);
  if (!notice) return null;
  const [tone, title, detail] = notice;
  return (
    <div
      role={tone === 'ok' ? 'status' : 'alert'}
      data-testid={`decision-${last.outcome.kind}`}
      className={`space-y-1 rounded-lg border p-3 ${TONE[tone]}`}
    >
      <p className="font-semibold">{title}</p>
      <p>{detail}</p>
      <CorrelationId value={last.outcome.correlationId} />
      {last.outcome.kind === 'unknown' && (
        <button type="button" className="btn-secondary" onClick={onRetry}>
          Thử lại
        </button>
      )}
    </div>
  );
}

/**
 * The "Quyết định" section of the case panel (FEAT-CAS-03 Slice B, D9–D13): the decided edges
 * leaving the current state, a confirm step, and one transition per confirmed decision.
 */
export function CaseDecisionSection({ findingCase }: { findingCase: FindingCase }) {
  const { token } = useAuth();
  const [choice, setChoice] = useState<Decision | null>(null);
  const [sending, setSending] = useState(false);
  const [last, setLast] = useState<Last | null>(null);
  const status = findingCase.status;
  const findingId = findingCase.finding_id;

  const send = useCallback(
    (decision: Decision) => {
      if (deciding.has(findingId)) return;
      deciding.add(findingId);
      setChoice(null);
      setLast(null);
      setSending(true);
      const owner = screenOwner(token ?? '');
      const onOutcome = (outcome: CaseOutcome) => publishCaseOutcome(findingId, outcome);
      // Never aborted: an answer that arrives after the section left is simply not shown.
      requestDecision(owner, findingId, decision, never())
        .then((outcome) => {
          setLast({ decision, outcome });
          if (outcome.kind === 'stale' || outcome.kind === 'not-allowed') {
            // D12: nothing was written; read the case once so the panel shows its current state.
            requestCase(owner, findingId, 'GET', never()).then(onOutcome);
          } else if (PANEL_KINDS.has(outcome.kind)) {
            onOutcome(outcome as CaseOutcome); // D11, D13: the new case, a 401, a replaced session
          }
        })
        .finally(() => {
          deciding.delete(findingId);
          setSending(false);
        });
    },
    [findingId, token]
  );

  const actions = decisionsFrom(status);
  // A choice made for a state the case has since left is not offered for confirmation.
  const pending = choice && choice.from === status ? choice : null;
  return (
    <div className="space-y-3" data-testid="case-decisions">
      {last && <DecisionNotice last={last} onRetry={() => send(last.decision)} />}
      {sending && (
        <p role="status" className="text-(--status-warn-text)">
          Đang ghi quyết định…
        </p>
      )}
      {pending ? (
        <div data-testid="decision-confirm" className="space-y-2 rounded-lg border p-3">
          <p>
            Ghi quyết định: {CASE_STATE_LABEL[pending.from]} → {CASE_STATE_LABEL[pending.to]}?
          </p>
          <div className="flex flex-wrap gap-2">
            <button type="button" className="btn-primary" onClick={() => send(pending)}>
              Xác nhận
            </button>
            <button type="button" className="btn-secondary" onClick={() => setChoice(null)}>
              Huỷ
            </button>
          </div>
        </div>
      ) : actions.length === 0 ? (
        <p data-testid="decision-none" className="text-(--text-secondary)">
          {noDecisionReason(status)}
        </p>
      ) : (
        <div className="flex flex-wrap gap-2">
          {actions.map(({ to, label }) => (
            <button
              key={to}
              type="button"
              className="btn-secondary"
              aria-disabled={sending}
              onClick={() => !sending && setChoice({ from: status, to })}
            >
              {label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
