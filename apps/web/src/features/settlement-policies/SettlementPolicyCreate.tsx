'use client';

import React, { useEffect, useRef, useState } from 'react';
import { Plus } from 'lucide-react';
import { CorrelationId } from '@/components/notifications/StatePanels';
import { SectionCard } from '@/components/ui/SectionCard';
import { clientRequestId } from '@/features/claim-policies/claim-policies-api';
import type { SessionOwner } from '@/features/claim-policies/session-request';
import type { AccountName } from './account-names';
import { DraftFields } from './DraftFields';
import type { NamesFailure } from './useSettlementPolicies';
import {
  EMPTY_DRAFT,
  FIELD_MESSAGE,
  FIELD_ORDER,
  createOutcome,
  draftBody,
  fieldProblems,
  type CreateOutcome,
  type DraftValues,
  type FieldProblems,
} from './draft-rules';
import { postDraft } from './settlement-policies-api';

/** SCR-RATE-01 settlement policy tab, create-draft part (FEAT-SET-01 Slice B2, D20). */
export function SettlementPolicyCreate({
  owner,
  names,
  namesFailure = null,
  onSessionInvalid,
  onWritten,
}: {
  owner: SessionOwner | null;
  /** Named accounts for the select; a failed read shows a UUID field and its reason (D18). */
  names: AccountName[] | null;
  namesFailure?: NamesFailure | null;
  onSessionInvalid: (correlationId: string) => void;
  /** Re-reads the list after a create or an unknown outcome. */
  onWritten: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [values, setValues] = useState<DraftValues>(EMPTY_DRAFT);
  const [local, setLocal] = useState<FieldProblems>({});
  const [outcome, setOutcome] = useState<CreateOutcome | null>(null);
  const [sending, setSending] = useState(false);
  const busy = useRef(false);
  const alive = useRef(new AbortController());
  useEffect(() => {
    const live = new AbortController();
    alive.current = live;
    return () => live.abort();
  }, []);

  const locked = outcome?.kind === 'forbidden' || outcome?.kind === 'replaced';
  const problems: FieldProblems = { ...local };
  if (outcome?.kind === 'invalid')
    for (const field of outcome.fields) problems[field] = FIELD_MESSAGE[field];
  const listed = FIELD_ORDER.filter((field) => problems[field]);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    // The ref, not rendered state, refuses a second send (Enter, double click) before a re-render.
    if (busy.current || locked) return;
    const found = fieldProblems(values);
    setLocal(found);
    const body = draftBody(values);
    if (!body) return;
    busy.current = true;
    setSending(true);
    setOutcome(null);
    const signal = alive.current.signal;
    const fallback = clientRequestId();
    try {
      const answer = await postDraft(owner, body, signal);
      if (signal.aborted) return;
      const next = createOutcome(answer, body, fallback);
      setOutcome(next);
      if (next.kind === 'session') onSessionInvalid(next.correlationId);
      if (next.kind === 'created') {
        setOpen(false);
        setValues(EMPTY_DRAFT);
      }
      if (next.reload) onWritten();
    } catch {
      // Aborted: the screen left, nothing to show.
    } finally {
      busy.current = false;
      if (!signal.aborted) setSending(false);
    }
  };

  const shown =
    outcome && (outcome.kind !== 'invalid' || outcome.fields.length === 0 || !open)
      ? outcome
      : null;
  return (
    <section aria-label="Tạo bản nháp chính sách đối soát" className="space-y-3">
      {!open && !locked && (
        <button
          type="button"
          className="btn-primary inline-flex items-center gap-2"
          onClick={() => {
            setOutcome(null);
            setOpen(true);
          }}
        >
          <Plus aria-hidden="true" size={16} />
          Tạo bản nháp
        </button>
      )}
      {shown && (
        <div
          role={shown.kind === 'created' ? 'status' : 'alert'}
          data-testid={`create-${shown.kind}`}
          className="modern-card space-y-1 p-4 text-sm"
        >
          <p>
            {shown.message}
            {shown.created && ` Phiên bản v${shown.created.version}.`}
          </p>
          <CorrelationId disclosure value={shown.correlationId} />
        </div>
      )}
      {open && !locked && (
        <SectionCard title="Bản nháp chính sách đối soát">
          <form noValidate onSubmit={submit} data-testid="create-form" className="space-y-4">
            {listed.length > 0 && (
              <div role="alert" data-testid="create-problems" className="text-sm">
                <p>Kiểm tra các trường được đánh dấu. Chưa có bản nháp nào được lưu.</p>
                {outcome?.kind === 'invalid' && (
                  <CorrelationId disclosure value={outcome.correlationId} />
                )}
              </div>
            )}
            <DraftFields
              values={values}
              setValues={setValues}
              problems={problems}
              names={names}
              namesFailure={namesFailure}
              disabled={sending}
            />
            <div className="flex flex-wrap gap-3">
              <button type="submit" className="btn-primary" disabled={sending}>
                {sending ? 'Đang tạo…' : 'Tạo bản nháp'}
              </button>
              <button
                type="button"
                className="btn-secondary"
                disabled={sending}
                onClick={() => {
                  setOpen(false);
                  setLocal({});
                }}
              >
                Đóng
              </button>
            </div>
          </form>
        </SectionCard>
      )}
    </section>
  );
}
