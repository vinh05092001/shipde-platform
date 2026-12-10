import React from 'react';
import { Filter, X } from 'lucide-react';
import { actionLabels, auditEntityLabels } from './labels';

export interface AuditFilterField {
  key: 'entity_type' | 'action' | 'from' | 'to';
  label: string;
  value: string;
  applied?: string | null;
  invalid?: boolean;
  onChange: (value: string) => void;
}

// The audit contract commits all exact-match fields together, only on submit.
export function AuditFilterControls({
  prefix,
  label,
  fields,
  pending,
  onSubmit,
  onClear,
  error,
}: {
  prefix: string;
  label: string;
  fields: AuditFilterField[];
  pending: boolean;
  onSubmit: React.FormEventHandler<HTMLFormElement>;
  onClear: () => void;
  error?: string;
}) {
  const active = fields.filter((field) => field.applied);
  const clearButton = (
    <button
      type="button"
      data-testid={prefix + '-clear'}
      className="btn-secondary"
      disabled={pending || (!active.length && !fields.some((field) => field.value))}
      onClick={onClear}
    >
      <X aria-hidden="true" size={14} />
      Xóa lọc
    </button>
  );
  return (
    <form
      aria-label={label}
      data-testid={prefix + '-form'}
      onSubmit={onSubmit}
      className="filter-bar"
    >
      <div className="filter-bar-row">
        {fields.map((field) => {
          const id = prefix + '-' + field.key;
          const options =
            field.key === 'action'
              ? actionLabels
              : field.key === 'entity_type'
                ? auditEntityLabels
                : null;
          return (
            <div className="filter-bar-field" key={id}>
              <label htmlFor={id}>{field.label}</label>
              <input
                className="modern-input h-10 w-full min-w-0 rounded-md px-3"
                id={id}
                data-testid={id}
                name={field.key}
                autoComplete="off"
                type={options ? 'text' : 'datetime-local'}
                step={options ? undefined : 1}
                lang="vi"
                list={options ? id + '-options' : undefined}
                placeholder={options ? 'Nhập hoặc chọn mã' : undefined}
                value={field.value}
                aria-invalid={field.invalid || undefined}
                aria-describedby={field.invalid ? prefix + '-error' : undefined}
                onChange={(event) => field.onChange(event.target.value)}
              />
              {options && (
                <datalist id={id + '-options'}>
                  {Array.from(options, ([code, name]) => (
                    <option key={code} value={code} label={name} />
                  ))}
                </datalist>
              )}
            </div>
          );
        })}
        <button
          type="submit"
          data-testid={prefix + '-apply'}
          className="btn-primary"
          disabled={pending}
        >
          <Filter aria-hidden="true" size={16} />
          Lọc
        </button>
        {!active.length && clearButton}
      </div>
      {error && (
        <p id={prefix + '-error'} role="alert" className="text-sm text-(--status-risk-text)">
          {error}
        </p>
      )}
      {active.length > 0 && (
        <div className="filter-bar-chips">
          <ul className="filter-bar-chips min-w-0" aria-label="Bộ lọc đang áp dụng">
            {active.map(({ key, label, applied }) => (
              <li key={key} className="filter-chip min-w-0 break-all">
                {label} · {applied}
              </li>
            ))}
          </ul>
          {clearButton}
        </div>
      )}
    </form>
  );
}
