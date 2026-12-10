'use client';

import React, { useId, useState } from 'react';
import { CorrelationId } from '@/components/notifications/StatePanels';
import { isDate } from '@/features/claim-policies/claim-policies-api';
import {
  CarrierAccountField,
  type AccountOptionsState,
} from '@/features/carriers/accounts/CarrierAccountPicker';
import type { AccountName } from './account-names';
import {
  HOLIDAY_MAX,
  SOURCE_MAX,
  type DraftField,
  type DraftValues,
  type FieldProblems,
} from './draft-rules';
import type { NamesFailure } from './useSettlementPolicies';

/** The picker's view of the names read: loaded, failed (with its reference) or still loading. */
export function namesState(
  names: AccountName[] | null,
  failure: NamesFailure | null
): AccountOptionsState {
  if (names) return { kind: 'ok', options: names };
  if (failure)
    return {
      kind: failure.forbidden ? 'forbidden' : 'failed',
      correlationId: failure.correlationId,
    };
  return { kind: 'loading' };
}

const WEEKDAYS: [number, string][] = [
  [1, 'Thứ 2'],
  [2, 'Thứ 3'],
  [3, 'Thứ 4'],
  [4, 'Thứ 5'],
  [5, 'Thứ 6'],
  [6, 'Thứ 7'],
  [7, 'Chủ nhật'],
];

/** The D20 inputs; each named field carries its fixed message and `aria-invalid`. */
const INPUT = 'modern-input block min-w-0 w-full rounded-lg px-3 py-2';

export function DraftFields({
  values,
  setValues,
  problems,
  names,
  namesFailure = null,
  disabled,
}: {
  values: DraftValues;
  setValues: React.Dispatch<React.SetStateAction<DraftValues>>;
  problems: FieldProblems;
  names: AccountName[] | null;
  namesFailure?: NamesFailure | null;
  disabled: boolean;
}) {
  const base = useId();
  const [holiday, setHoliday] = useState('');
  const id = (field: DraftField) => `${base}-${field}`;
  const props = (field: DraftField) => ({
    id: id(field),
    disabled,
    'aria-invalid': problems[field] ? true : undefined,
    'aria-describedby': problems[field] ? `${id(field)}-error` : undefined,
  });
  const text = (field: DraftField) => ({
    ...props(field),
    value: values[field] as string,
    onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
      const { value } = event.target;
      setValues((previous) => ({ ...previous, [field]: value }));
    },
  });
  const error = (field: DraftField) =>
    problems[field] ? (
      <p id={`${id(field)}-error`} className="text-xs text-(--status-risk-text)">
        {problems[field]}
      </p>
    ) : null;
  const toggleDay = (day: number) =>
    setValues((previous) => ({
      ...previous,
      batch_weekdays: previous.batch_weekdays.includes(day)
        ? previous.batch_weekdays.filter((d) => d !== day)
        : [...previous.batch_weekdays, day],
    }));
  const addHoliday = () => {
    if (!isDate(holiday) || values.holidays.includes(holiday)) return;
    setValues((previous) => ({ ...previous, holidays: [...previous.holidays, holiday].sort() }));
    setHoliday('');
  };

  const accountId = id('carrier_account_id');
  const accountNote = `${accountId}-accounts-note`;
  const accountState = namesState(names, namesFailure);
  const accountValue = values.carrier_account_id;
  const visibleAccountState =
    accountState.kind === 'ok' &&
    accountValue &&
    !accountState.options.some(({ id }) => id === accountValue)
      ? {
          ...accountState,
          options: [
            ...accountState.options,
            { id: accountValue, label: `Tài khoản chưa có tên · …${accountValue.slice(-6)}` },
          ],
        }
      : accountState;
  const accountDescription = problems.carrier_account_id ? `${accountId}-error` : undefined;

  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
      <div className="space-y-1 sm:col-span-2">
        <label htmlFor={id('carrier_account_id')}>Tài khoản hãng</label>
        {namesFailure && names === null ? (
          <>
            <div
              id={accountNote}
              role="alert"
              data-testid={
                namesFailure.forbidden ? 'account-picker-forbidden' : 'account-picker-failed'
              }
              className="space-y-1 text-xs text-(--text-secondary)"
            >
              <p>
                {namesFailure.forbidden
                  ? 'Bạn không có quyền xem danh sách tài khoản hãng.'
                  : 'Không tải được danh sách tài khoản hãng.'}{' '}
                Nhập mã tài khoản hãng bên dưới.
              </p>
              <CorrelationId disclosure value={namesFailure.correlationId} />
            </div>
            <input
              id={accountId}
              className={`${INPUT} font-mono`}
              placeholder="Mã tài khoản hãng"
              autoComplete="off"
              spellCheck={false}
              disabled={disabled}
              value={accountValue}
              aria-invalid={problems.carrier_account_id ? true : undefined}
              aria-describedby={[accountDescription, accountNote].filter(Boolean).join(' ')}
              onChange={text('carrier_account_id').onChange}
            />
          </>
        ) : (
          <CarrierAccountField
            state={visibleAccountState}
            id={accountId}
            className={INPUT}
            placeholder="Mã tài khoản hãng"
            value={accountValue}
            onChange={(value) =>
              setValues((previous) => ({ ...previous, carrier_account_id: value }))
            }
            disabled={disabled}
            invalid={Boolean(problems.carrier_account_id)}
            describedBy={accountDescription}
          />
        )}
        {error('carrier_account_id')}
      </div>
      <div className="space-y-1">
        <label htmlFor={id('eligibility_days_after_delivery')}>Đủ điều kiện sau giao (ngày)</label>
        <input className={INPUT} inputMode="numeric" {...text('eligibility_days_after_delivery')} />
        {error('eligibility_days_after_delivery')}
      </div>
      <div className="space-y-1">
        <label htmlFor={id('transfer_lag_business_days')}>
          Chuyển tiền sau chốt (ngày làm việc)
        </label>
        <input className={INPUT} inputMode="numeric" {...text('transfer_lag_business_days')} />
        {error('transfer_lag_business_days')}
      </div>
      <fieldset
        className="space-y-1 sm:col-span-2"
        aria-describedby={problems.batch_weekdays ? `${id('batch_weekdays')}-error` : undefined}
      >
        <legend>Ngày chốt phiên</legend>
        <div className="flex flex-wrap gap-3">
          {WEEKDAYS.map(([day, label]) => (
            <label key={day} className="flex items-center gap-1 text-sm">
              <input
                type="checkbox"
                disabled={disabled}
                checked={values.batch_weekdays.includes(day)}
                onChange={() => toggleDay(day)}
              />
              {label}
            </label>
          ))}
        </div>
        {error('batch_weekdays')}
      </fieldset>
      <div className="space-y-1">
        <label htmlFor={id('batch_cutoff_time')}>Giờ chốt phiên (giờ Việt Nam)</label>
        <input className={INPUT} type="time" {...text('batch_cutoff_time')} />
        {error('batch_cutoff_time')}
      </div>
      <div className="space-y-1">
        <label htmlFor={id('holidays')}>Ngày nghỉ (tối đa {HOLIDAY_MAX})</label>
        <div className="flex gap-2">
          <input
            className={INPUT}
            type="date"
            {...props('holidays')}
            value={holiday}
            onChange={(event) => setHoliday(event.target.value)}
          />
          <button
            type="button"
            className="btn-secondary shrink-0"
            disabled={disabled}
            onClick={addHoliday}
          >
            Thêm ngày nghỉ
          </button>
        </div>
        {values.holidays.length > 0 && (
          <ul aria-label="Ngày nghỉ đã thêm" className="flex flex-wrap gap-2 text-sm">
            {values.holidays.map((day) => (
              <li key={day} className="flex items-center gap-1 tabular-nums">
                {day}
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={disabled}
                  aria-label={`Bỏ ngày nghỉ ${day}`}
                  onClick={() =>
                    setValues((previous) => ({
                      ...previous,
                      holidays: previous.holidays.filter((d) => d !== day),
                    }))
                  }
                >
                  ×
                </button>
              </li>
            ))}
          </ul>
        )}
        {error('holidays')}
      </div>
      <div className="space-y-1 sm:col-span-2">
        <label htmlFor={id('source_reference')}>Nguồn hợp đồng (tối đa {SOURCE_MAX} ký tự)</label>
        <input className={INPUT} autoComplete="off" {...text('source_reference')} />
        {error('source_reference')}
      </div>
      <div className="space-y-1">
        <label htmlFor={id('effective_from')}>Hiệu lực từ ngày</label>
        <input className={INPUT} type="date" {...text('effective_from')} />
        {error('effective_from')}
      </div>
      <div className="space-y-1">
        <label htmlFor={id('effective_to')}>Hiệu lực đến ngày (để trống nếu không thời hạn)</label>
        <input className={INPUT} type="date" {...text('effective_to')} />
        {error('effective_to')}
      </div>
    </div>
  );
}
