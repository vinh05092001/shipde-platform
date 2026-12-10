'use client';

import React, { useId, useState } from 'react';
import { SectionCard } from '@/components/ui/SectionCard';
import { screenOwner } from '@/features/claim-policies/session-request';
import {
  EMPTY_FORM,
  ZONES,
  ZONE_LABEL,
  checkSimulationForm,
  formFromSearch,
  queryParams,
  type FormField,
  type SimulationForm,
  type SimulationQuery,
} from './simulation-form';
import { SimulationResult } from './SimulationResult';
import { useRateSimulation } from './useRateSimulation';

/** The form a page link carries; a link holding a valid example runs it on open (D14). */
function linkedForm(): SimulationForm {
  if (typeof window === 'undefined') return EMPTY_FORM;
  return formFromSearch(window.location.search);
}

function linkedQuery(form: SimulationForm): SimulationQuery | null {
  const checked = checkSimulationForm(form);
  return checked.ok ? checked.query : null;
}

const NUMBER_FIELDS: { field: Exclude<FormField, 'id' | 'zone'>; label: string }[] = [
  { field: 'weight', label: 'Cân nặng thực tế (g)' },
  { field: 'length', label: 'Dài (cm)' },
  { field: 'width', label: 'Rộng (cm)' },
  { field: 'height', label: 'Cao (cm)' },
];

/** SCR-RATE-01 simulator tab: price one test parcel on one rate version (FEAT-RATE-05 B1). */
export function RateSimulatorTab({
  token,
  onSessionInvalid,
}: {
  token: string;
  onSessionInvalid: (correlationId: string) => void;
}) {
  const [owner] = useState(() => screenOwner(token));
  const [form, setForm] = useState(linkedForm);
  const [initial] = useState(() => linkedQuery(form));
  const [problem, setProblem] = useState<{ field: FormField; message: string } | null>(null);
  const simulation = useRateSimulation(owner, initial, onSessionInvalid);
  const baseId = useId();
  const idOf = (field: FormField) => `${baseId}-${field}`;
  const problemId = `${baseId}-problem`;

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    const checked = checkSimulationForm(form);
    if (!checked.ok) {
      setProblem({ field: checked.field, message: checked.message });
      document.getElementById(idOf(checked.field))?.focus();
      return;
    }
    setProblem(null);
    const url = new URL(window.location.href);
    url.search = queryParams(checked.query).toString();
    window.history.replaceState(window.history.state, '', url);
    simulation.simulate(checked.query);
  };

  const describe = (field: FormField) => ({
    'aria-invalid': problem?.field === field,
    'aria-describedby': problem?.field === field ? problemId : undefined,
  });
  const set =
    (field: FormField) => (event: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
      setForm((previous) => ({ ...previous, [field]: event.target.value }));
      if (problem?.field === field) setProblem(null);
    };

  return (
    <div className="space-y-4">
      <SectionCard>
        <form className="mb-3 flex flex-wrap items-end gap-3" onSubmit={submit} noValidate>
          <div className="flex w-full flex-col gap-1">
            <label htmlFor={idOf('id')} className="text-sm font-semibold">
              Mã phiên bản biểu giá
            </label>
            <input
              id={idOf('id')}
              className="modern-input w-96 max-w-full font-mono"
              value={form.id}
              autoComplete="off"
              spellCheck={false}
              onChange={set('id')}
              {...describe('id')}
            />
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor={idOf('zone')} className="text-sm font-semibold">
              Vùng giá
            </label>
            <select
              id={idOf('zone')}
              className="modern-input"
              value={form.zone}
              onChange={set('zone')}
              {...describe('zone')}
            >
              <option value="">Chọn vùng</option>
              {ZONES.map((zone) => (
                <option key={zone} value={zone}>
                  {ZONE_LABEL[zone]}
                </option>
              ))}
            </select>
          </div>
          {NUMBER_FIELDS.map(({ field, label }) => (
            <div key={field} className="flex flex-col gap-1">
              <label htmlFor={idOf(field)} className="text-sm font-semibold">
                {label}
              </label>
              <input
                id={idOf(field)}
                className="modern-input w-32 tabular-nums"
                value={form[field]}
                inputMode="numeric"
                autoComplete="off"
                onChange={set(field)}
                {...describe(field)}
              />
            </div>
          ))}
          <button type="submit" className="btn-primary">
            Tính thử
          </button>
          {problem && (
            <p id={problemId} role="alert" className="w-full text-sm">
              {problem.message}
            </p>
          )}
        </form>
        <p className="text-sm text-(--text-secondary)">
          Kích thước là tuỳ chọn: nhập đủ cả ba cạnh để tính cân nặng quy đổi, hoặc để trống cả ba.
        </p>
      </SectionCard>
      <SimulationResult {...simulation} />
    </div>
  );
}
