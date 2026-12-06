'use client';

import React, { useRef, useState } from 'react';
import {
  createSupportCommand,
  DESCRIPTION_LIMITS,
  FIELD_ORDER,
  fieldProblems,
  SUBJECT_LIMITS,
  type FieldProblems,
  type SupportField,
} from './support-command';
import { DraftPrompt, DraftStatus } from './DraftPrompt';
import { chooseDraft, draftClaim, editDraft, type DraftOwner } from './draft-store';
import { SupportProblem } from './SupportProblem';
import { useSupportDraft } from './useSupportDraft';
import type { useSupportCreate } from './useSupportCreate';

const LABEL: Record<SupportField, string> = { subject: 'Tiêu đề', description: 'Mô tả' };
const count = (value: string) => Array.from(value.trim()).length;

/**
 * SCR-SUP-02 without context, files or consent (later slices). Text stays as typed on every
 * failure; while a ticket may exist the text is locked so a retry cannot become a second ticket.
 * FEAT-COM-08 B: the text is autosaved as a server draft and offered back after sign-in.
 */
export function SupportRequestForm({
  create,
  owner,
  onSignedOut,
}: {
  create: ReturnType<typeof useSupportCreate>;
  /** The signed-in session; null while signed out (the form is then locked). */
  owner: DraftOwner | null;
  onSignedOut: () => void;
}) {
  const sendFrozen = !owner || create.sending || create.uncertain || create.locked !== null;
  const draft = useSupportDraft(owner, onSignedOut, sendFrozen);
  const values = draft.values;
  const [problems, setProblems] = useState<FieldProblems>({});
  const inputs = useRef<Partial<Record<SupportField, HTMLInputElement | HTMLTextAreaElement>>>({});
  // A recovery or conflict choice comes first, so neither text is overwritten unseen.
  const frozen = sendFrozen || draft.offer !== null;

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (frozen) return;
    const found = fieldProblems(values.subject, values.description);
    setProblems(found);
    const first = FIELD_ORDER.find((field) => found[field]);
    if (first) {
      inputs.current[first]?.focus();
      return;
    }
    // The create discards this form's draft on the server (D8); no request follows it here.
    const claim = owner ? draftClaim(owner) : null;
    const command = createSupportCommand(values.subject, values.description, claim);
    if (command) create.submit(command);
  };

  const edit = (field: SupportField, value: string) => {
    if (frozen) return;
    editDraft({ ...values, [field]: value });
    if (problems[field]) setProblems((prev) => ({ ...prev, [field]: undefined }));
  };

  const listed = FIELD_ORDER.filter((field) => problems[field]);
  const field = (name: SupportField, max: number) => {
    const shared = {
      id: `support-${name}`,
      ref: (element: HTMLInputElement | HTMLTextAreaElement | null) => {
        inputs.current[name] = element ?? undefined;
      },
      className: 'modern-input',
      value: values[name],
      readOnly: frozen,
      'aria-required': true,
      'aria-invalid': Boolean(problems[name]),
      'aria-describedby': `support-${name}-hint${problems[name] ? ` support-${name}-error` : ''}`,
    };
    return (
      <div className="space-y-1">
        <label htmlFor={`support-${name}`} className="block text-sm font-medium">
          {LABEL[name]} *
        </label>
        {name === 'subject' ? (
          <input {...shared} onChange={(event) => edit(name, event.target.value)} />
        ) : (
          <textarea {...shared} rows={8} onChange={(event) => edit(name, event.target.value)} />
        )}
        <p id={`support-${name}-hint`} className="text-xs tabular-nums text-[var(--text-muted)]">
          {count(values[name])}/{max} ký tự
        </p>
        {problems[name] && (
          <p id={`support-${name}-error`} className="text-sm text-[var(--status-risk-text)]">
            {problems[name]}
          </p>
        )}
      </div>
    );
  };

  return (
    <form noValidate onSubmit={submit} className="max-w-3xl space-y-4" aria-busy={create.sending}>
      {draft.offer && owner && (
        <DraftPrompt draft={{ ...draft, offer: draft.offer }} onChoose={chooseDraft} />
      )}
      {listed.length > 0 && (
        <div
          role="alert"
          data-testid="support-validation-summary"
          className="rounded-lg border border-[var(--status-risk-border)] bg-[var(--status-risk-bg)] p-3 text-sm text-[var(--status-risk-text)]"
        >
          <p>Có {listed.length} trường cần sửa trước khi gửi:</p>
          <ul className="list-disc pl-5">
            {listed.map((name) => (
              <li key={name}>
                <a href={`#support-${name}`}>{problems[name]}</a>
              </li>
            ))}
          </ul>
        </div>
      )}
      {field('subject', SUBJECT_LIMITS.max)}
      {field('description', DESCRIPTION_LIMITS.max)}
      <DraftStatus draft={draft} signedIn={owner !== null} />
      <p className="text-sm text-[var(--text-muted)]">
        Yêu cầu này không cấp cho đội ngũ Ship Dễ quyền xem dữ liệu đơn hàng của shop.
      </p>
      {create.error && !create.sending && (
        <SupportProblem
          error={create.locked ?? create.error}
          uncertain={create.uncertain}
          action="create"
          onRetry={create.retry}
        />
      )}
      <button
        type="submit"
        className="btn-primary"
        data-testid="support-submit"
        disabled={frozen}
        aria-disabled={frozen}
      >
        {create.sending ? 'Đang gửi yêu cầu…' : 'Gửi yêu cầu hỗ trợ'}
      </button>
    </form>
  );
}
