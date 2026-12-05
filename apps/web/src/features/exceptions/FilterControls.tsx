'use client';

import React, { useId, useState } from 'react';
import type { WorkboxFilters } from './exceptions-api';
import {
  RANGE_LIMITS,
  type RangeKey,
  UNASSIGNED,
  draftOf,
  isFiltered,
  parseRanges,
} from './filter-query';
import {
  CARRIERS,
  CARRIER_LABEL,
  DUE_BADGE,
  DUE_STATES,
  STATUSES,
  STATUS_LABEL,
  TYPES,
  TYPE_LABEL,
} from './labels';

type Item = { value: string; name: string };

function Select(props: {
  label: string;
  all: string;
  value: string;
  options: Item[];
  onChange: (value: string) => void;
}) {
  // The label sits beside the select, not around it: a wrapping label's text would also carry every
  // option, so "Người xử lý" would name the status select through its "Đã giao người xử lý" option.
  const id = useId();
  return (
    <div className="flex flex-col gap-1 text-sm font-semibold">
      <label htmlFor={id}>{props.label}</label>
      <select
        id={id}
        className="modern-input"
        value={props.value}
        onChange={(event) => props.onChange(event.target.value)}
      >
        <option value="">{props.all}</option>
        {props.options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.name}
          </option>
        ))}
      </select>
    </div>
  );
}

const items = (codes: readonly string[], names: Record<string, string>): Item[] =>
  codes.map((value) => ({ value, name: names[value] }));
const DUE_NAMES = Object.fromEntries(DUE_STATES.map((s) => [s, DUE_BADGE[s as 'OVERDUE'].label]));

/** Range pairs as shown: a legend, the unit, and the min and max field (D16). */
const RANGES: { legend: string; unit: string; min: RangeKey; max: RangeKey }[] = [
  { legend: 'Tuổi ngoại lệ', unit: 'giờ', min: 'min_age_hours', max: 'max_age_hours' },
  { legend: 'COD', unit: '₫', min: 'cod_min', max: 'cod_max' },
  { legend: 'Số lần giao thất bại', unit: 'lần', min: 'min_attempts', max: 'max_attempts' },
];

/** D17's fixed message: a value the API would refuse, or a max below its min. */
function problem(key: RangeKey, text: string): string {
  const fits = /^\d+$/.test(text.trim()) && Number(text.trim()) <= RANGE_LIMITS[key];
  if (fits) return 'Phải lớn hơn hoặc bằng giá trị "Từ".';
  return `Nhập số nguyên từ 0 đến ${RANGE_LIMITS[key].toLocaleString('vi-VN')}.`;
}

/**
 * SCR-EXC-01 filters (Slice B, B2 D16-D18). Selects apply at once; the range inputs apply together
 * on "Áp dụng" and only when every value is one the API accepts (D17). Mount with a `key` that the
 * parent changes on "Xoá bộ lọc", so the inputs restart from the applied filters.
 */
export function FilterControls({
  filters,
  userId,
  onChange,
  onClear,
}: {
  filters: WorkboxFilters;
  userId: string | null;
  onChange: (filters: WorkboxFilters) => void;
  onClear: () => void;
}) {
  const [draft, setDraft] = useState(() => draftOf(filters));
  const [invalid, setInvalid] = useState<RangeKey[]>([]);
  const owner =
    filters.assigned_to === undefined
      ? ''
      : filters.assigned_to === UNASSIGNED
        ? UNASSIGNED
        : 'SELF';
  const owners: Item[] = [{ value: UNASSIGNED, name: 'Chưa có người xử lý' }];
  if (userId) owners.push({ value: 'SELF', name: 'Tôi phụ trách' });
  const set = <K extends keyof WorkboxFilters>(key: K, value: WorkboxFilters[K] | '') => {
    const next = { ...filters };
    if (value === '' || value === undefined) delete next[key];
    else next[key] = value as WorkboxFilters[K];
    onChange(next);
  };

  const apply = (event: React.FormEvent) => {
    event.preventDefault();
    const { ranges, invalid: bad } = parseRanges(draft);
    setInvalid(bad);
    if (bad.length) return;
    const next = { ...filters };
    for (const { min, max } of RANGES) for (const key of [min, max]) delete next[key];
    onChange({ ...next, ...ranges });
  };

  return (
    <form
      className="flex flex-wrap items-end gap-3"
      aria-label="Lọc hộp việc ngoại lệ"
      onSubmit={apply}
      noValidate
    >
      <Select
        label="Loại ngoại lệ"
        all="Tất cả loại"
        value={filters.type}
        options={items(TYPES, TYPE_LABEL)}
        onChange={(type) => onChange({ ...filters, type: type as WorkboxFilters['type'] })}
      />
      <Select
        label="Trạng thái xử lý"
        all="Đang xử lý (mặc định)"
        value={filters.status}
        options={items(STATUSES, STATUS_LABEL)}
        onChange={(status) => onChange({ ...filters, status: status as WorkboxFilters['status'] })}
      />
      <Select
        label="Hãng vận chuyển"
        all="Tất cả hãng"
        value={filters.carrier_code ?? ''}
        options={items(CARRIERS, CARRIER_LABEL)}
        onChange={(v) => set('carrier_code', v as WorkboxFilters['carrier_code'])}
      />
      <Select
        label="Mức gấp"
        all="Mọi mức gấp"
        value={filters.due_state ?? ''}
        options={items(DUE_STATES, DUE_NAMES)}
        onChange={(v) => set('due_state', v as WorkboxFilters['due_state'])}
      />
      <Select
        label="Người xử lý"
        all="Mọi người xử lý"
        value={owner}
        options={owners}
        onChange={(v) => set('assigned_to', v === 'SELF' ? (userId ?? '') : v)}
      />
      {RANGES.map(({ legend, unit, min, max }) => (
        <fieldset key={legend} className="flex flex-col gap-1">
          <legend className="text-sm font-semibold">
            {legend} ({unit})
          </legend>
          <div className="flex gap-2">
            {(
              [
                [min, 'Từ'],
                [max, 'Đến'],
              ] as const
            ).map(([key, side]) => {
              const wrong = invalid.includes(key);
              return (
                <div key={key} className="flex w-32 flex-col gap-1">
                  <input
                    className="modern-input"
                    inputMode="numeric"
                    autoComplete="off"
                    aria-label={`${legend} ${side.toLowerCase()} (${unit})`}
                    placeholder={side}
                    value={draft[key]}
                    aria-invalid={wrong || undefined}
                    aria-describedby={wrong ? `exception-filter-${key}-error` : undefined}
                    onChange={(event) => setDraft({ ...draft, [key]: event.target.value })}
                  />
                  {wrong && (
                    <p
                      id={`exception-filter-${key}-error`}
                      className="text-xs text-(--status-risk-text)"
                    >
                      {problem(key, draft[key])}
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        </fieldset>
      ))}
      <button type="submit" className="btn-primary">
        Áp dụng
      </button>
      {isFiltered(filters) && (
        <button type="button" className="btn-secondary" onClick={onClear}>
          Xoá bộ lọc
        </button>
      )}
    </form>
  );
}
