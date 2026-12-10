'use client';

import { useEffect, useState } from 'react';
import { listBankStatementImports } from '@/features/bank-statements/bank-statements-api';
import {
  type AccountChoice,
  useCarrierAccountOptions,
} from '@/features/carriers/accounts/CarrierAccountPicker';
import { ENVIRONMENT_LABEL } from '@/features/carriers/accounts/form';
import type { CarrierAccountOption } from '@/features/carriers/accounts/options-api';
import { CARRIER_LABEL } from '@/features/claim-policies/labels';
import type { SessionInvalid } from '@/features/cod-ledger/SessionScreen';
import { beginLedgerSession, isCurrentSession } from '@/features/cod-ledger/session-end';

const INPUT = 'modern-input block w-full min-w-0 rounded-lg px-3 py-2';
type ChoiceProps = {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  'aria-invalid'?: true;
  'aria-describedby'?: string;
  disabled?: boolean;
};

export function useStatementChoices(token: string, onSessionInvalid: SessionInvalid) {
  const [choices, setChoices] = useState<AccountChoice[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [state, setState] = useState<'loading' | 'ok' | 'failed'>('loading');
  useEffect(() => {
    const controller = new AbortController();
    const session = beginLedgerSession(token);
    void listBankStatementImports(token, { cursor, limit: 50 }, controller.signal)
      .then((result) => {
        if (controller.signal.aborted || !isCurrentSession(session)) return;
        if (!result.ok) {
          if (result.kind === 'unauthorized') onSessionInvalid(session, result.correlationId);
          setState('failed');
          return;
        }
        const items = result.data.items.map((item) => ({
          id: item.id,
          label: `${item.file_name} · Lần nhập ${item.revision}`,
        }));
        setChoices((prev) => (cursor ? [...prev, ...items] : items));
        setNext(result.data.next_cursor);
        setState('ok');
      })
      .catch(() => {
        if (!controller.signal.aborted) setState('failed');
      });
    return () => controller.abort();
  }, [token, cursor, onSessionInvalid]);
  return {
    choices,
    state,
    loadMore:
      next && state === 'ok'
        ? () => {
            setState('loading');
            setCursor(next);
          }
        : undefined,
  };
}

function ChoiceField({
  id,
  label,
  value,
  onChange,
  choices,
  state,
  loadMore,
  allowOther = false,
  ...props
}: ChoiceProps & {
  choices: AccountChoice[];
  state: 'loading' | 'ok' | 'failed';
  loadMore?: () => void;
  allowOther?: boolean;
}) {
  const [manual, setManual] = useState(false);
  return (
    <div className="min-w-0 flex-1 space-y-1">
      <label htmlFor={id} className="block text-sm font-medium">
        {label}
      </label>
      {(state === 'failed' && !choices.length) || manual ? (
        <>
          <p className="text-meta">
            {manual
              ? 'Dán mã cần tra cứu.'
              : 'Không tải được danh sách. Bạn có thể dán mã để tiếp tục.'}
          </p>
          <input
            {...props}
            id={id}
            className={INPUT}
            value={value}
            autoComplete="off"
            spellCheck={false}
            placeholder="Dán mã tại đây"
            onChange={(e) => onChange(e.target.value)}
          />
        </>
      ) : (
        <select
          {...props}
          id={id}
          className={INPUT}
          value={value}
          aria-busy={state === 'loading'}
          onChange={(e) => onChange(e.target.value)}
        >
          <option value="">
            {state === 'loading'
              ? 'Đang tải danh sách…'
              : choices.length
                ? 'Chọn từ danh sách'
                : 'Danh sách trống'}
          </option>
          {choices.map((choice) => (
            <option key={choice.id} value={choice.id}>
              {choice.label}
            </option>
          ))}
        </select>
      )}
      {loadMore && (
        <button
          type="button"
          disabled={props.disabled}
          className="btn-secondary"
          onClick={loadMore}
        >
          Xem sao kê cũ hơn
        </button>
      )}
      {(allowOther || (state === 'failed' && choices.length > 0)) && (
        <button
          type="button"
          disabled={props.disabled}
          className="btn-secondary"
          onClick={() => {
            setManual(!manual);
            onChange('');
          }}
        >
          {manual ? 'Chọn từ danh sách' : 'Dùng mã khác'}
        </button>
      )}
    </div>
  );
}

export function StatementChoice({
  source,
  ...props
}: ChoiceProps & { source: ReturnType<typeof useStatementChoices> }) {
  return <ChoiceField {...props} {...source} />;
}

function bankAccountChoices(options: CarrierAccountOption[]): AccountChoice[] {
  const labels = options.map(
    ({ carrier_code, alias, environment }) =>
      `${CARRIER_LABEL[carrier_code]} · ${alias} · ${ENVIRONMENT_LABEL[environment]}`
  );
  const counts = new Map<string, number>();
  const positions = new Map<string, number>();
  for (const label of labels) counts.set(label, (counts.get(label) ?? 0) + 1);

  return options.map(({ id }, index) => {
    const label = labels[index];
    if (counts.get(label) === 1) return { id, label };
    const position = (positions.get(label) ?? 0) + 1;
    positions.set(label, position);
    return { id, label: `${label} · Mục ${position}` };
  });
}

export function AccountChoiceField({
  token,
  onSessionInvalid,
  ...props
}: ChoiceProps & { token: string; onSessionInvalid: SessionInvalid }) {
  const [session] = useState(() => beginLedgerSession(token));
  const state = useCarrierAccountOptions(
    token,
    (cid) => onSessionInvalid(session, cid),
    bankAccountChoices
  );
  // A successful list can still omit legacy accounts that have no environment.
  return (
    <ChoiceField
      {...props}
      state={state.kind === 'ok' || state.kind === 'loading' ? state.kind : 'failed'}
      choices={state.kind === 'ok' ? state.options : []}
      allowOther={state.kind === 'ok'}
    />
  );
}
