import React from 'react';
import type { LucideIcon } from 'lucide-react';
import { SectionCard } from '@/components/ui/SectionCard';

export function fieldId(path: string): string {
  return `so-${path.replace(/[^a-z0-9]+/gi, '-')}`;
}

interface FieldProps {
  path: string;
  label: string;
  error?: string;
  hint?: string;
  className?: string;
  /** A group rule broken outside this field (partial dimensions): marks it and names that message. */
  groupError?: { id: string; active: boolean };
  children: (props: {
    id: string;
    'aria-invalid': boolean;
    'aria-describedby'?: string;
  }) => React.ReactNode;
}

/** Label, control and its inline error. The control keeps its value whatever the error says. */
export function Field({
  path,
  label,
  error,
  hint,
  className = '',
  groupError,
  children,
}: FieldProps) {
  const id = fieldId(path);
  const describedBy = [error ? `${id}-error` : '', hint ? `${id}-hint` : '', groupError?.id ?? '']
    .filter(Boolean)
    .join(' ');
  const invalid = !!error || !!groupError?.active;
  return (
    <div className={`flex flex-col gap-1 ${className}`}>
      <label htmlFor={id} className="text-sm font-medium text-(--text-secondary)">
        {label}
      </label>
      {children({ id, 'aria-invalid': invalid, 'aria-describedby': describedBy || undefined })}
      {hint && (
        <p id={`${id}-hint`} className="text-xs text-(--text-muted)">
          {hint}
        </p>
      )}
      {error && (
        <p id={`${id}-error`} className="text-xs text-(--status-risk-text)">
          {error}
        </p>
      )}
    </div>
  );
}

interface TextFieldProps {
  path: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  error?: string;
  hint?: string;
  inputMode?: 'numeric' | 'tel' | 'text';
  className?: string;
  groupError?: FieldProps['groupError'];
}

export function TextField({ value, onChange, inputMode = 'text', ...field }: TextFieldProps) {
  return (
    <Field {...field}>
      {(control) => (
        <input
          {...control}
          type="text"
          inputMode={inputMode}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          className={`modern-input ${inputMode === 'numeric' ? 'tabular-nums' : ''}`}
        />
      )}
    </Field>
  );
}

export function Section({
  title,
  icon,
  children,
}: {
  title: string;
  icon?: LucideIcon;
  children: React.ReactNode;
}) {
  return (
    <SectionCard title={title} icon={icon}>
      <fieldset className="m-0 min-w-0 border-0 p-0">
        <legend className="sr-only">{title}</legend>
        <div className="grid min-w-0 gap-4 sm:grid-cols-2">{children}</div>
      </fieldset>
    </SectionCard>
  );
}
