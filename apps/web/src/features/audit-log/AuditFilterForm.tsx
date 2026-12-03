'use client';

import React, { useState } from 'react';
import { Filter, X } from 'lucide-react';
import { validFilter, type AuditFilters } from './api';

type Field = 'entity_type' | 'action';

export interface AuditFilterFormProps {
  applied: AuditFilters;
  /** A request is in flight: applying, clearing and Enter do nothing until it settles. */
  pending: boolean;
  onApply: (filters: AuditFilters) => void;
}

const LABELS: Record<Field, { label: string; hint: string; placeholder: string }> = {
  entity_type: {
    label: 'Loại đối tượng',
    hint: 'Đúng tên đã ghi, ví dụ Branch hoặc auth/login.',
    placeholder: 'Branch',
  },
  action: {
    label: 'Hành động',
    hint: 'Đúng mã đã ghi, ví dụ BRANCH_DEACTIVATED hoặc carrier.connect.accepted.',
    placeholder: 'BRANCH_DEACTIVATED',
  },
};

/** Exact entity type and action filters (A1 D4). Values apply only on submit. */
export function AuditFilterForm({ applied, pending, onApply }: AuditFilterFormProps) {
  const [draft, setDraft] = useState<Record<Field, string>>({
    entity_type: applied.entityType ?? '',
    action: applied.action ?? '',
  });
  const [invalid, setInvalid] = useState<Field[]>([]);
  const filtered = applied.entityType !== null || applied.action !== null;

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (pending) return;
    const values = { entity_type: draft.entity_type.trim(), action: draft.action.trim() };
    const bad = (Object.keys(values) as Field[]).filter(
      (field) => values[field] !== '' && !validFilter(values[field], field)
    );
    setInvalid(bad);
    if (bad.length) return;
    onApply({ entityType: values.entity_type || null, action: values.action || null });
  };

  const clear = () => {
    if (pending) return;
    setDraft({ entity_type: '', action: '' });
    setInvalid([]);
    onApply({ entityType: null, action: null });
  };

  return (
    <form
      onSubmit={submit}
      aria-label="Lọc nhật ký"
      data-testid="audit-filter-form"
      className="flex flex-wrap items-end gap-3 border-b border-(--border-subtle) pb-4"
    >
      {(Object.keys(LABELS) as Field[]).map((field) => {
        const wrong = invalid.includes(field);
        const id = `audit-filter-${field}`;
        return (
          <div key={field} className="flex min-w-56 flex-1 flex-col gap-1">
            <label htmlFor={id} className="text-sm font-medium text-(--text-primary)">
              {LABELS[field].label}
            </label>
            {/* No maxLength: an overlong value is refused on submit, never truncated and sent. */}
            <input
              id={id}
              data-testid={id}
              className="modern-input h-10 rounded-md px-3 font-mono"
              value={draft[field]}
              placeholder={LABELS[field].placeholder}
              autoComplete="off"
              aria-invalid={wrong || undefined}
              aria-describedby={`${id}-hint`}
              onChange={(event) => setDraft((prev) => ({ ...prev, [field]: event.target.value }))}
            />
            <p
              id={`${id}-hint`}
              className={`text-xs ${wrong ? 'text-(--status-risk-text)' : 'text-(--text-secondary)'}`}
            >
              {wrong ? `${LABELS[field].label} không hợp lệ. ` : ''}
              {LABELS[field].hint}
            </p>
          </div>
        );
      })}
      <div className="flex gap-2 pb-5">
        <button
          type="submit"
          className="btn-primary inline-flex h-10 items-center gap-2 rounded-md px-4"
          data-testid="audit-filter-apply"
          disabled={pending}
        >
          <Filter aria-hidden="true" className="h-4 w-4" />
          Lọc
        </button>
        <button
          type="button"
          className="btn-secondary inline-flex h-10 items-center gap-2 rounded-md px-4"
          data-testid="audit-filter-clear"
          disabled={pending || (!filtered && !draft.entity_type && !draft.action)}
          onClick={clear}
        >
          <X aria-hidden="true" className="h-4 w-4" />
          Xóa bộ lọc
        </button>
      </div>
    </form>
  );
}
