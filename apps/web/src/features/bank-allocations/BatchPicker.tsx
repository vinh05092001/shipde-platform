'use client';

import { useCallback, useState, type RefObject } from 'react';
import { CorrelationId } from '@/components/notifications/StatePanels';
import {
  CarrierAccountField,
  useCarrierAccountOptions,
} from '@/features/carriers/accounts/CarrierAccountPicker';
import type { CarrierAccountOption } from '@/features/carriers/accounts/options-api';
import { ENVIRONMENT_LABEL } from '@/features/carriers/accounts/form';
import { CARRIER_LABEL } from '@/features/claim-policies/labels';
import { beginLedgerSession } from '@/features/cod-ledger/session-end';
import { formatVnd } from '@/features/finding-cases/case-labels';
import {
  fetchBatches,
  fetchPeriods,
  PAGE_SIZE,
  PERIOD_PAGE_SIZE,
} from '@/features/settlement-batches/batch-api';
import {
  ChoiceField,
  INPUT,
  PickerPaging,
  ReadState,
  TechnicalField,
} from './AllocationPickerField';
import { BATCH_REF_RE } from './bank-allocations-api';
import { businessLabel, usePickerRead, type PickerContext } from './picker-data';

export type BatchSelection = {
  account: string;
  ref: string;
  period?: string;
  exact?: boolean;
  reported?: number;
};
type Control = RefObject<HTMLInputElement | HTMLSelectElement | null>;
export function accountChoices(options: CarrierAccountOption[]) {
  const counts = new Map<string, number>();
  return options.map((o) => {
    const label = `${CARRIER_LABEL[o.carrier_code]} · ${businessLabel(o.alias)} · ${ENVIRONMENT_LABEL[o.environment]}`;
    const n = (counts.get(label) ?? 0) + 1;
    counts.set(label, n);
    return { id: o.id, label: n === 1 ? label : `${label} · Mục ${n}` };
  });
}

const dateLabel = (day: string) => day.split('-').reverse().join('/');
export function BatchPicker({
  context,
  value,
  onChange,
  prefix,
  disabled,
  invalid,
  describedBy,
  accountRef,
  batchRef,
}: {
  context: PickerContext;
  value: BatchSelection;
  onChange: (value: BatchSelection) => void;
  prefix: 'alloc' | 'query';
  disabled?: boolean;
  invalid?: string | null;
  describedBy?: string;
  accountRef: Control;
  batchRef: RefObject<HTMLSelectElement | null>;
}) {
  const { token, onSessionInvalid } = context;
  const [session] = useState(() => beginLedgerSession(token));
  const accountState = useCarrierAccountOptions(
    token,
    (ref) => onSessionInvalid(session, ref),
    accountChoices
  );
  const [pageState, setPage] = useState({ period: '', page: 1 });
  const page = pageState.period === value.period ? pageState.page : 1;
  const canList =
    accountState.kind === 'ok' && accountState.options.some((o) => o.id === value.account);
  const loadPeriods = useCallback((s: AbortSignal) => fetchPeriods(token, s), [token]);
  const loadBatches = useCallback(
    (s: AbortSignal) => fetchBatches(token, value.period ?? '', page, s),
    [token, value.period, page]
  );
  const periods = usePickerRead(context, canList ? 'periods' : null, loadPeriods);
  const batches = usePickerRead(
    context,
    canList && value.period ? `${value.period}:${page}` : null,
    loadBatches
  );
  const periodItems = periods.answer && 'value' in periods.answer ? periods.answer.value.items : [];
  const batchPage = batches.answer && 'value' in batches.answer ? batches.answer.value : null;
  const batchItems =
    batchPage?.items.filter(
      (b) => b.carrier_account_id === value.account && BATCH_REF_RE.test(b.external_batch_ref)
    ) ?? [];
  const choices = batchItems.map((b) => ({
    id: b.external_batch_ref,
    label: `${businessLabel(b.external_batch_ref)} · ${formatVnd(b.carrier_reported_amount_vnd)}`,
  }));
  if (value.ref && !choices.some((b) => b.id === value.ref))
    choices.push({
      id: value.ref,
      label: BATCH_REF_RE.test(value.ref) ? businessLabel(value.ref) : 'Đợt đã chọn',
    });

  // The shared picker normally exposes a typed fallback and displays unknown UUIDs.
  // Keep both behind the technical disclosure in this workflow.
  const accountId = `${prefix}-account-id`;
  const refId = `${prefix}-batch-ref`;
  const accountLabel = prefix === 'alloc' ? 'Tài khoản hãng vận chuyển' : 'Tài khoản hãng cần xem';
  return (
    <div className="grid min-w-0 gap-2">
      {accountState.kind === 'ok' || accountState.kind === 'loading' ? (
        <CarrierAccountField
          id={accountId}
          label={accountLabel}
          state={accountState}
          value={canList ? value.account : ''}
          onChange={(id) => {
            setPage({ period: '', page: 1 });
            onChange({ account: id, ref: '' });
          }}
          controlRef={accountRef}
          disabled={disabled}
          invalid={invalid === accountId}
          describedBy={invalid === accountId ? describedBy : undefined}
        />
      ) : (
        <div role="alert" className="text-sm">
          {accountState.kind === 'forbidden'
            ? 'Bạn chưa có quyền xem danh sách tài khoản hãng.'
            : 'Chưa tải được danh sách tài khoản hãng.'}
          <CorrelationId disclosure value={accountState.correlationId} />
        </div>
      )}
      <ChoiceField
        id={`${prefix}-period`}
        label="Kỳ đối soát"
        value={value.period ?? ''}
        choices={periodItems
          .filter((p) => p.carrier_account_id === value.account)
          .map((p) => ({
            id: p.id,
            label: `${dateLabel(p.period_start)} – ${dateLabel(p.period_end)}`,
          }))}
        placeholder="Chọn kỳ đối soát"
        disabled={disabled || !canList}
        onChange={(id) => {
          setPage({ period: id, page: 1 });
          onChange({ account: value.account, period: id, ref: '' });
        }}
      />
      <ReadState state={periods} enabled={canList} disabled={disabled} />
      {canList && periodItems.length === PERIOD_PAGE_SIZE && (
        <p className="text-meta">Hiển thị trong 200 kỳ mới nhất.</p>
      )}
      <ChoiceField
        id={refId}
        label={prefix === 'alloc' ? 'Đợt đối soát' : 'Đợt đối soát cần xem'}
        value={value.ref}
        choices={choices}
        placeholder="Chọn đợt đối soát"
        disabled={disabled}
        invalid={invalid === refId}
        describedBy={invalid === refId ? describedBy : undefined}
        controlRef={batchRef}
        onChange={(ref) => {
          const row = batchItems.find((b) => b.external_batch_ref === ref);
          onChange({
            account: value.account,
            period: value.period,
            ref,
            reported: row?.carrier_reported_amount_vnd,
          });
        }}
      />
      {value.exact && (
        <p className="text-meta">
          Đã chọn theo tham chiếu khớp chính xác. Bạn có thể chọn đợt khác.
        </p>
      )}
      <ReadState state={batches} enabled={!!value.period && canList} disabled={disabled} />
      <PickerPaging
        disabled={disabled}
        previous={
          page > 1 ? () => setPage({ period: value.period ?? '', page: page - 1 }) : undefined
        }
        next={
          batchPage?.items.length === PAGE_SIZE
            ? () => setPage({ period: value.period ?? '', page: page + 1 })
            : undefined
        }
      />
      <TechnicalField>
        <p>Dùng mã do bộ phận hỗ trợ cung cấp khi không tìm thấy trong danh sách.</p>
        <label htmlFor={`${accountId}-technical`}>Mã tài khoản hãng</label>
        <input
          id={`${accountId}-technical`}
          className={INPUT}
          disabled={disabled}
          autoComplete="off"
          value={value.account}
          onChange={(e) => onChange({ account: e.target.value.trim(), ref: '' })}
        />
        <label htmlFor={`${refId}-technical`}>Mã đợt đối soát</label>
        <input
          id={`${refId}-technical`}
          className={INPUT}
          disabled={disabled}
          autoComplete="off"
          value={value.ref}
          onChange={(e) => onChange({ account: value.account, ref: e.target.value.trim() })}
        />
      </TechnicalField>
    </div>
  );
}
