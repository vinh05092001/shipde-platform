'use client';

import React, { useId, useState } from 'react';
import type { SettlementBatch } from '@shipde/contracts';
import type { BatchCommand } from './batch-write-api';
import {
  ACTION_TITLE,
  BANK_OBSERVATION_LABEL,
  FIELD_TEXT,
  parseBank,
  parseRegister,
  parseTransfer,
} from './record-labels';

/** The form the panel has open: a new batch of the period, or one dimension of one batch. */
export type RecordTarget =
  | { kind: 'register'; periodId: string }
  | { kind: 'transfer' | 'bank'; periodId: string; batch: SettlementBatch };

function Field(props: {
  name: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  locked: boolean;
  invalid: boolean;
  type?: 'text' | 'date';
  inputMode?: 'numeric';
}) {
  const id = useId();
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="block text-sm font-medium">
        {props.label}
      </label>
      <input
        id={id}
        name={props.name}
        type={props.type ?? 'text'}
        inputMode={props.inputMode}
        className="modern-input w-full"
        value={props.value}
        readOnly={props.locked}
        aria-invalid={props.invalid}
        onChange={(event) => props.onChange(event.target.value)}
      />
    </div>
  );
}

/**
 * One record form (D12). Values are checked with the API's rules before anything is sent; while a
 * command is sending or its outcome is unknown the fields are locked so a resend is unchanged (D13).
 */
export function RecordForm(props: {
  target: RecordTarget;
  locked: boolean;
  unknown: boolean;
  onSubmit: (command: BatchCommand) => void;
  onResend: () => void;
  onCancel: () => void;
}) {
  const { target, locked, unknown } = props;
  const [a, setA] = useState('');
  const [b, setB] = useState('');
  const [c, setC] = useState('');
  const [field, setField] = useState<string | null>(null);
  const edit = (set: (v: string) => void) => (value: string) => {
    set(value);
    setField(null);
  };

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (locked) return;
    const { periodId } = target;
    if (target.kind === 'register') {
      const parsed = parseRegister(a, b, c);
      if (!parsed.ok) return setField(parsed.field);
      return props.onSubmit({ kind: 'register', periodId, body: parsed.body });
    }
    const batchId = target.batch.id;
    if (target.kind === 'transfer') {
      const parsed = parseTransfer(a);
      if (!parsed.ok) return setField(parsed.field);
      return props.onSubmit({ kind: 'transfer', periodId, batchId, body: parsed.body });
    }
    const parsed = parseBank(a, b, target.batch.bank_observation_version);
    if (!parsed.ok) return setField(parsed.field);
    props.onSubmit({ kind: 'bank', periodId, batchId, body: parsed.body });
  };

  const common = { locked, onChange: edit(setA), value: a };
  return (
    <form
      noValidate
      onSubmit={submit}
      data-testid={`record-form-${target.kind}`}
      className="space-y-3"
    >
      <h3 className="font-semibold">
        {ACTION_TITLE[target.kind]}
        {target.kind !== 'register' && (
          <span className="clamp-2 font-mono" title={target.batch.external_batch_ref}>
            {target.batch.external_batch_ref}
          </span>
        )}
      </h3>
      {target.kind === 'register' && (
        <>
          <Field
            {...common}
            name="external_batch_ref"
            label="Mã lô của hãng"
            invalid={field === 'external_batch_ref'}
          />
          <Field
            name="carrier_reported_amount_vnd"
            label="Số tiền hãng báo (VND)"
            inputMode="numeric"
            value={b}
            onChange={edit(setB)}
            locked={locked}
            invalid={field === 'carrier_reported_amount_vnd'}
          />
          <Field
            name="carrier_reported_waybill_count"
            label="Số vận đơn hãng khai (không bắt buộc)"
            inputMode="numeric"
            value={c}
            onChange={edit(setC)}
            locked={locked}
            invalid={field === 'carrier_reported_waybill_count'}
          />
        </>
      )}
      {target.kind === 'transfer' && (
        <Field
          {...common}
          name="reported_on"
          type="date"
          label="Ngày hãng báo đã chuyển"
          invalid={field === 'reported_on'}
        />
      )}
      {target.kind === 'bank' && (
        <>
          <Field
            {...common}
            name="received_amount_vnd"
            inputMode="numeric"
            label={`${BANK_OBSERVATION_LABEL} (VND)`}
            invalid={field === 'received_amount_vnd'}
          />
          <Field
            name="reason"
            label="Lý do ghi nhận"
            value={b}
            onChange={edit(setB)}
            locked={locked}
            invalid={field === 'reason'}
          />
        </>
      )}
      {field && (
        <p role="alert" data-testid="field-error" className="text-sm text-(--status-risk-text)">
          {FIELD_TEXT[field]}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {unknown ? (
          <button type="button" className="btn-primary" onClick={props.onResend}>
            Gửi lại
          </button>
        ) : (
          <button type="submit" className="btn-primary" disabled={locked}>
            Ghi nhận
          </button>
        )}
        <button
          type="button"
          className="btn-secondary"
          disabled={locked && !unknown}
          onClick={props.onCancel}
        >
          Huỷ
        </button>
      </div>
    </form>
  );
}
