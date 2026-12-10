'use client';

import React, { useEffect, useId, useRef, useState } from 'react';
import { CorrelationId } from '@/components/notifications/StatePanels';
import { accountLabel } from '@/features/settlement-policies/account-names';
import { sharedAccountOptions, type CarrierAccountOption } from './options-api';

export interface AccountChoice {
  id: string;
  label: string;
}

/** What the picker knows about the account list; every failure keeps only a kind and a reference. */
export type AccountOptionsState =
  | { kind: 'loading' }
  | { kind: 'ok'; options: AccountChoice[] }
  | { kind: 'forbidden' | 'failed' | 'expired'; correlationId: string | null };

export const toChoice = (o: CarrierAccountOption): AccountChoice => ({
  id: o.id,
  label: accountLabel(o.carrier_code, o.alias, o.id),
});

const defaultChoices = (options: CarrierAccountOption[]) => options.map(toChoice);

/**
 * Loads the safe options list for `token` (several pickers share one request). A 401 is reported
 * once through `onExpired`; the picker itself then falls back to the typed id.
 */
export function useCarrierAccountOptions(
  token: string | null,
  onExpired?: (correlationId: string | null) => void,
  formatChoices: (options: CarrierAccountOption[]) => AccountChoice[] = defaultChoices
): AccountOptionsState {
  const [state, setState] = useState<{ token: string | null; value: AccountOptionsState }>({
    token,
    value: { kind: 'loading' },
  });
  const expired = useRef(onExpired);
  useEffect(() => {
    expired.current = onExpired;
  }, [onExpired]);
  useEffect(() => {
    let live = true;
    void sharedAccountOptions(token).then((result) => {
      if (!live) return;
      if (result.kind === 'expired') expired.current?.(result.correlationId);
      setState({
        token,
        value:
          result.kind === 'ok'
            ? { kind: 'ok', options: formatChoices(result.options) }
            : { kind: result.kind, correlationId: result.correlationId },
      });
    });
    return () => {
      live = false;
    };
  }, [token, formatChoices]);
  return state.token === token ? state.value : { kind: 'loading' };
}

const BASE = 'modern-input block min-w-0 w-full rounded-lg px-3 py-2';
const FALLBACK_HINT = 'Nhập mã tài khoản hãng (UUID) bên dưới.';

function failureText(
  state: Extract<AccountOptionsState, { correlationId: string | null }>,
  discloseReference: boolean
) {
  const ref =
    state.correlationId && !discloseReference ? ` (mã tham chiếu ${state.correlationId})` : '';
  if (state.kind === 'forbidden')
    return `Bạn không có quyền xem danh sách tài khoản hãng${ref}. ${FALLBACK_HINT}`;
  if (state.kind === 'expired')
    return `Phiên đăng nhập đã hết hạn nên không tải được danh sách tài khoản hãng${ref}. Đăng nhập lại, hoặc nhập mã tài khoản hãng (UUID) bên dưới.`;
  return `Không tải được danh sách tài khoản hãng${ref}. ${FALLBACK_HINT}`;
}

export interface CarrierAccountFieldProps {
  discloseReference?: boolean;
  /** The control's id, for the caller's own `<label htmlFor>`. */
  id?: string;
  /** A visible label rendered by the picker; leave out when the caller has its own label. */
  label?: string;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  invalid?: boolean;
  describedBy?: string;
  /** Classes of the select or the fallback input; defaults to the shared form input style. */
  className?: string;
  /** The fallback input's placeholder. */
  placeholder?: string;
  /** The first, empty option: "Chọn tài khoản" for a form, "Tất cả tài khoản" for a filter. */
  emptyLabel?: string;
  required?: boolean;
  /** `data-testid` of the select or the fallback input. */
  testId?: string;
  /** Receives the select or the fallback input, e.g. to focus the field after a rejected submit. */
  controlRef?: React.RefObject<HTMLInputElement | HTMLSelectElement | null>;
}

/**
 * A carrier account chooser with the same value/onChange contract as the typed UUID it replaces:
 * a select when the list loads, and the typed id (with a visible reason) when it cannot.
 */
export function CarrierAccountField({
  state,
  discloseReference = false,
  id,
  label,
  value,
  onChange,
  disabled,
  invalid,
  describedBy,
  className = BASE,
  placeholder = 'Mã tài khoản hãng (UUID)',
  emptyLabel = 'Chọn tài khoản',
  required,
  testId,
  controlRef,
}: CarrierAccountFieldProps & { state: AccountOptionsState }) {
  const attachRef = (element: HTMLInputElement | HTMLSelectElement | null) => {
    if (controlRef) controlRef.current = element;
  };
  const fallbackId = useId();
  const controlId = id ?? fallbackId;
  const noteId = `${controlId}-accounts-note`;
  const note = (
    role: 'status' | 'alert',
    text: string,
    kind: string
  ): { node: React.ReactNode; id: string } => ({
    id: noteId,
    node: (
      <p
        id={noteId}
        role={role}
        data-testid={`account-picker-${kind}`}
        className="text-xs text-(--text-secondary)"
      >
        {text}
      </p>
    ),
  });
  const shared = {
    id: controlId,
    disabled,
    required,
    'aria-invalid': invalid ? true : undefined,
    'data-testid': testId,
  };
  const describe = (extra?: string) => [describedBy, extra].filter(Boolean).join(' ') || undefined;
  const labelNode = label ? (
    <label htmlFor={controlId} className="block text-sm font-medium">
      {label}
    </label>
  ) : null;

  if (state.kind === 'loading')
    return (
      <>
        {labelNode}
        <select
          {...shared}
          ref={attachRef}
          className={className}
          value=""
          disabled
          aria-busy
          aria-describedby={describe()}
          onChange={() => {}}
        >
          <option value="">Đang tải tài khoản hãng…</option>
        </select>
      </>
    );

  if (state.kind !== 'ok') {
    const { node, id: idOfNote } = note('alert', failureText(state, discloseReference), state.kind);
    return (
      <>
        {labelNode}
        {node}
        {discloseReference && <CorrelationId disclosure value={state.correlationId} />}
        <input
          {...shared}
          ref={attachRef}
          className={`${className} font-mono`}
          placeholder={placeholder}
          autoComplete="off"
          spellCheck={false}
          value={value}
          aria-describedby={describe(idOfNote)}
          onChange={(event) => onChange(event.target.value)}
        />
      </>
    );
  }

  const { options } = state;
  const known = options.some((o) => o.id === value);
  const empty =
    options.length === 0
      ? note('status', 'Chưa có tài khoản hãng nào trong phạm vi của bạn', 'empty')
      : null;
  return (
    <>
      {labelNode}
      <select
        {...shared}
        ref={attachRef}
        className={className}
        value={value}
        disabled={disabled || (options.length === 0 && !value)}
        aria-describedby={describe(empty?.id)}
        onChange={(event) => onChange(event.target.value)}
      >
        <option value="">{emptyLabel}</option>
        {/* An id set elsewhere (a link, an earlier answer) stays visible and selectable. */}
        {value && !known && <option value={value}>{value}</option>}
        {options.map((o) => (
          <option key={o.id} value={o.id}>
            {o.label}
          </option>
        ))}
      </select>
      {empty?.node}
    </>
  );
}

/** `CarrierAccountField` fed by the options endpoint for `token`. */
export function CarrierAccountPicker({
  token,
  onExpired,
  ...props
}: CarrierAccountFieldProps & {
  token: string | null;
  onExpired?: (correlationId: string | null) => void;
}) {
  const state = useCarrierAccountOptions(token, onExpired);
  return <CarrierAccountField state={state} {...props} />;
}
