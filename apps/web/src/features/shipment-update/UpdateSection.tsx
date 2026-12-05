'use client';

import React, { useState } from 'react';
import { FEE_PAYERS, type ShipmentDraft } from '../shipment-drafts/draft-api';
import { OK, RISK, WARN } from '../shipment-drafts/DraftOutcome';
import {
  buildPatch,
  changedFields,
  LABEL,
  NOTE_MAX,
  noteLength,
  PAYER_LABEL,
  valuesOf,
  type FieldName,
  type Problems,
} from '../shipment-drafts/draft-form';
import { PRICE_FIELDS } from './update-api';
import { commandText, fieldList, isSettled, updateFailureText } from './update-outcome';
import { useUpdateCommand } from './useUpdateCommand';

export interface UpdateSectionProps {
  token: string;
  /** A created shipment (draft status CREATED), as the editor last read it. */
  draft: ShipmentDraft;
  /** Re-reads the draft so its current version follows an applied update. */
  refresh: () => void;
  onExpired: () => void;
}

const NUMBERS: FieldName[] = ['weight_gram', 'declared_value_vnd', 'cod_vnd'];
const DIMENSIONS: FieldName[] = ['length_cm', 'width_cm', 'height_cm'];

/** SCR-SHIP-01 update action of a created shipment (FEAT-SHP-05 Slice B, D13–D16). */
export function UpdateSection({ token, draft, refresh, onExpired }: UpdateSectionProps) {
  const { state, send, check } = useUpdateCommand(token, draft.id, onExpired, refresh);
  const { frozen, command, error, sending } = state;
  const [form, setForm] = useState(() => ({ version: draft.version, values: valuesOf(draft) }));
  const [confirmed, setConfirmed] = useState(false);
  const [problems, setProblems] = useState<Problems>({});
  const [unchanged, setUnchanged] = useState(false);
  // D13: a new current version (an applied update, or another user's) reloads the form, never
  // while a key is frozen; a stale form could otherwise undo someone else's change.
  if (form.version !== draft.version && !frozen && !sending) {
    setForm({ version: draft.version, values: valuesOf(draft) });
    setConfirmed(false);
    setProblems({});
  }

  const locked = frozen !== null || sending;
  const priced = changedFields(form.values, draft).filter((f) => PRICE_FIELDS.includes(f));
  const edit = (name: FieldName, value: string) => {
    setForm((f) => ({ ...f, values: { ...f.values, [name]: value } }));
    setConfirmed(false);
    setUnchanged(false);
  };
  const submit = () => {
    if (locked || form.version !== draft.version) return;
    const built = buildPatch(form.values, draft);
    setProblems(built.problems);
    setUnchanged(built.patch === null && Object.keys(built.problems).length === 0);
    if (!built.patch || (priced.length > 0 && !confirmed)) return;
    send(priced.length > 0 ? { ...built.patch, confirm_requote: true } : built.patch);
  };

  const field = (name: FieldName) => (
    <div className="space-y-1" key={name}>
      <label htmlFor={`update-${name}`} className="block text-sm font-medium">
        {LABEL[name]}
      </label>
      <input
        id={`update-${name}`}
        className="modern-input tabular-nums"
        inputMode="numeric"
        value={form.values[name]}
        readOnly={locked}
        aria-invalid={Boolean(problems[name])}
        onChange={(e) => edit(name, e.target.value)}
      />
      {problems[name] && <p className="text-sm text-[var(--status-risk-text)]">{problems[name]}</p>}
    </div>
  );
  const settled = command !== null && isSettled(command);
  const tone = !command
    ? RISK
    : command.status === 'UPDATED' && command.next_action === null
      ? OK
      : settled
        ? WARN
        : RISK;

  return (
    <section aria-labelledby="update-heading" className="space-y-3" data-testid="update-section">
      <h2 id="update-heading" className="text-lg font-semibold text-[var(--text-primary)]">
        Sửa vận đơn đã tạo
      </h2>
      <p className="text-sm text-[var(--text-muted)]">
        Chỉ gửi các trường bạn thay đổi so với phiên bản {draft.version}. Đổi khối lượng, kích
        thước, COD, giá trị khai báo hoặc người trả phí sẽ làm hãng tính lại phí.
      </p>
      {command && (
        <div
          role={settled ? 'status' : 'alert'}
          className={tone}
          data-testid="update-outcome"
          data-status={command.status}
        >
          <p>{commandText(command)}</p>
        </div>
      )}
      {error && (
        <div role="alert" className={RISK} data-testid="update-error" data-kind={error.kind}>
          <p>
            {updateFailureText(error.kind, frozen !== null, error.currentVersion, error.fields)}
          </p>
          {error.correlationId && (
            <p className="text-xs">
              Mã tra cứu: <span className="font-mono break-all">{error.correlationId}</span>
            </p>
          )}
        </div>
      )}
      {frozen && (
        <button
          type="button"
          className="btn-secondary"
          data-testid="update-check-again"
          onClick={check}
          disabled={sending}
        >
          {sending ? 'Đang kiểm tra…' : 'Kiểm tra lại đúng yêu cầu đã gửi'}
        </button>
      )}
      <form
        noValidate
        aria-busy={sending}
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <div className="grid gap-4 sm:grid-cols-2">
          {NUMBERS.map(field)}
          <div className="space-y-1">
            <label htmlFor="update-fee_payer" className="block text-sm font-medium">
              {LABEL.fee_payer}
            </label>
            <select
              id="update-fee_payer"
              className="modern-input"
              value={form.values.fee_payer}
              disabled={locked}
              onChange={(e) => edit('fee_payer', e.target.value)}
            >
              {FEE_PAYERS.map((p) => (
                <option key={p} value={p}>
                  {PAYER_LABEL[p]}
                </option>
              ))}
            </select>
          </div>
        </div>
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">Kích thước (để trống cả ba nếu chưa đo)</legend>
          <div className="grid gap-4 sm:grid-cols-3">{DIMENSIONS.map(field)}</div>
          {problems.dimensions && (
            <p className="text-sm text-[var(--status-risk-text)]">{problems.dimensions}</p>
          )}
        </fieldset>
        <div className="space-y-1">
          <label htmlFor="update-note" className="block text-sm font-medium">
            {LABEL.note}
          </label>
          <textarea
            id="update-note"
            className="modern-input"
            rows={2}
            value={form.values.note}
            readOnly={locked}
            aria-invalid={Boolean(problems.note)}
            onChange={(e) => edit('note', e.target.value)}
          />
          <p className="text-xs tabular-nums text-[var(--text-muted)]">
            {noteLength(form.values.note)}/{NOTE_MAX} ký tự
          </p>
          {problems.note && (
            <p className="text-sm text-[var(--status-risk-text)]">{problems.note}</p>
          )}
        </div>
        {unchanged && (
          <p role="status" className={WARN}>
            Chưa có thay đổi nào so với phiên bản {draft.version}.
          </p>
        )}
        {priced.length > 0 && !locked && (
          <label className="flex items-start gap-2 text-sm" data-testid="update-requote">
            <input
              type="checkbox"
              checked={confirmed}
              onChange={(e) => setConfirmed(e.target.checked)}
            />
            Tôi đồng ý để hãng tính lại phí vì thay đổi {fieldList(priced)}; phí cũ không còn được
            giữ.
          </label>
        )}
        {!frozen && (
          <button
            type="submit"
            className="btn-primary"
            data-testid="update-send"
            disabled={sending || (priced.length > 0 && !confirmed)}
          >
            {sending ? 'Đang gửi…' : 'Gửi sửa vận đơn cho hãng'}
          </button>
        )}
      </form>
    </section>
  );
}
