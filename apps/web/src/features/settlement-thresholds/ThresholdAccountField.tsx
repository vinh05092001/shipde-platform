'use client';

import { CorrelationId } from '@/components/notifications/StatePanels';
import {
  CarrierAccountField,
  type AccountOptionsState,
} from '@/features/carriers/accounts/CarrierAccountPicker';

export const INPUT = 'modern-input block min-h-10 w-full min-w-0 px-3 py-2 text-sm';
export const LABEL = 'block text-sm font-medium text-(--text-primary)';

export function ThresholdAccountField({
  state,
  id,
  value,
  onChange,
  emptyLabel,
}: {
  state: AccountOptionsState;
  id: string;
  value: string;
  onChange: (value: string) => void;
  emptyLabel?: string;
}) {
  const failed = state.kind !== 'ok' && state.kind !== 'loading' ? state : null;
  const fieldState: AccountOptionsState =
    state.kind === 'ok' && value && !state.options.some((o) => o.id === value)
      ? {
          kind: 'ok',
          options: [...state.options, { id: value, label: 'Tài khoản ngoài danh sách' }],
        }
      : failed
        ? { ...failed, correlationId: null }
        : state;
  const field = (
    <CarrierAccountField
      state={fieldState}
      id={id}
      value={value}
      onChange={onChange}
      emptyLabel={emptyLabel}
      placeholder="Nhập mã tài khoản hãng"
      className={INPUT}
    />
  );
  if (!failed) return field;
  return (
    <div className="space-y-1">
      <p role="status" className="text-xs text-(--text-secondary)">
        Chưa tải được tài khoản hãng.
      </p>
      <details>
        <summary className="cursor-pointer text-sm">Chi tiết kỹ thuật</summary>
        {field}
      </details>
      <CorrelationId disclosure value={failed.correlationId} />
    </div>
  );
}
