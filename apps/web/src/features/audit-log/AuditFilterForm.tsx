'use client';

import React, { useState } from 'react';
import { AuditFilterControls } from './AuditFilterControls';
import { auditActionLabel, auditEntityLabels } from './labels';
import { validFilter, type AuditFilters } from './api';

type Field = 'entity_type' | 'action';

export interface AuditFilterFormProps {
  applied: AuditFilters;
  /** A request is in flight: applying, clearing and Enter do nothing until it settles. */
  pending: boolean;
  onApply: (filters: AuditFilters) => void;
}

/** Exact entity type and action filters (A1 D4). Values apply only on submit. */
export function AuditFilterForm({ applied, pending, onApply }: AuditFilterFormProps) {
  const [draft, setDraft] = useState<Record<Field, string>>({
    entity_type: applied.entityType ?? '',
    action: applied.action ?? '',
  });
  const [invalid, setInvalid] = useState<Field[]>([]);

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
    <AuditFilterControls
      prefix="audit-filter"
      label="Lọc nhật ký"
      pending={pending}
      onSubmit={submit}
      onClear={clear}
      error={
        invalid.length ? 'Nhập đúng mã đối tượng và mã hành động đã ghi trong nhật ký.' : undefined
      }
      fields={(['entity_type', 'action'] as const).map((key) => ({
        key,
        label: key === 'action' ? 'Hành động' : 'Loại đối tượng',
        value: draft[key],
        invalid: invalid.includes(key),
        applied:
          key === 'action'
            ? (auditActionLabel(applied.action ?? '') ?? applied.action)
            : (auditEntityLabels.get(applied.entityType ?? '') ?? applied.entityType),
        onChange: (value) => setDraft((prev) => ({ ...prev, [key]: value })),
      }))}
    />
  );
}
