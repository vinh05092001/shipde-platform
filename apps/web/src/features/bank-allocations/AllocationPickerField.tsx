'use client';

import type { ReactNode, Ref } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { CorrelationId } from '@/components/notifications/StatePanels';
import type { Choice } from './picker-data';

export const INPUT = 'modern-input mt-1 w-full min-w-0 rounded-md px-3 py-2 text-sm';
export type PickerFieldProps = {
  id: string;
  invalid?: boolean;
  describedBy?: string;
  disabled?: boolean;
};
export function ChoiceField({
  id,
  label,
  value,
  onChange,
  choices,
  placeholder,
  invalid,
  disabled,
  describedBy,
  controlRef,
}: PickerFieldProps & {
  label: string;
  value: string;
  onChange: (value: string) => void;
  choices: Choice[];
  placeholder: string;
  controlRef?: Ref<HTMLSelectElement>;
}) {
  return (
    <div className="min-w-0">
      <label htmlFor={id} className="block text-sm font-medium">
        {label}
      </label>
      <select
        id={id}
        ref={controlRef}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className={INPUT}
        disabled={disabled}
        aria-invalid={invalid || undefined}
        aria-describedby={describedBy}
      >
        <option value="">{placeholder}</option>
        {choices.map((choice) => (
          <option key={choice.id} value={choice.id}>
            {choice.label}
          </option>
        ))}
      </select>
    </div>
  );
}

export function ReadState({
  state,
  enabled = true,
  disabled,
}: {
  state: {
    answer: { error: string; reference: string | null } | { value: unknown } | null;
    retry: () => void;
  };
  enabled?: boolean;
  disabled?: boolean;
}) {
  if (!enabled) return null;
  if (!state.answer)
    return (
      <p className="text-meta" role="status">
        Đang tải danh sách…
      </p>
    );
  if ('value' in state.answer) return null;
  return (
    <div className="space-y-2">
      <p role="alert" className="text-sm text-(--status-risk-text)">
        {state.answer.error}
      </p>
      <CorrelationId disclosure value={state.answer.reference} />
      <button type="button" className="btn-secondary" disabled={disabled} onClick={state.retry}>
        Tải lại danh sách
      </button>
    </div>
  );
}

export function PickerPaging({
  previous,
  next,
  disabled,
}: {
  previous?: () => void;
  next?: () => void;
  disabled?: boolean;
}) {
  if (!previous && !next) return null;
  return (
    <div className="flex flex-wrap gap-2">
      {previous && (
        <button type="button" className="btn-secondary" disabled={disabled} onClick={previous}>
          <ChevronLeft size={14} aria-hidden="true" /> Trang trước
        </button>
      )}
      {next && (
        <button type="button" className="btn-secondary" disabled={disabled} onClick={next}>
          Trang sau <ChevronRight size={14} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}

export function TechnicalField({ children }: { children: ReactNode }) {
  return (
    <details className="space-y-2 text-sm text-(--text-secondary)">
      <summary className="cursor-pointer">Chi tiết kỹ thuật</summary>
      {children}
    </details>
  );
}
