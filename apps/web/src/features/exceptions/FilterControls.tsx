'use client';

import React, { useId, useLayoutEffect, useRef, useState } from 'react';
import type { WorkboxFilters } from './exceptions-api';
import {
  RANGE_KEYS,
  RANGE_LIMITS,
  type RangeKey,
  UNASSIGNED,
  draftOf,
  isFiltered,
  parseOptionalUuidFilter,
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
  selectRef?: React.Ref<HTMLSelectElement>;
  onChange: (value: string) => void;
}) {
  // The label sits beside the select, not around it: a wrapping label's text would also carry every
  // option, so "Người xử lý" would name the status select through its "Đã giao người xử lý" option.
  const id = useId();
  return (
    <div className="flex min-w-0 flex-col gap-1 text-sm font-semibold max-sm:col-span-5 max-sm:even:col-span-7 max-sm:last:col-span-full">
      <label htmlFor={id}>{props.label}</label>
      <select
        id={id}
        ref={props.selectRef}
        className="modern-input max-sm:px-2"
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
type RangePair = { legend: string; unit: string; min: RangeKey; max: RangeKey };
const COD: RangePair = { legend: 'COD', unit: '₫', min: 'cod_min', max: 'cod_max' };
const MORE_RANGES: RangePair[] = [
  { legend: 'Tuổi ngoại lệ', unit: 'giờ', min: 'min_age_hours', max: 'max_age_hours' },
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
  focusAfterClear,
}: {
  filters: WorkboxFilters;
  userId: string | null;
  onChange: (filters: WorkboxFilters) => void;
  onClear: () => void;
  focusAfterClear: boolean;
}) {
  const [draft, setDraft] = useState(() => draftOf(filters));
  const [invalid, setInvalid] = useState<RangeKey[]>([]);
  const [warehouseDraft, setWarehouseDraft] = useState(() => filters.warehouse_id ?? '');
  const [warehouseInvalid, setWarehouseInvalid] = useState(false);
  const initialCustomOwner =
    filters.assigned_to !== undefined &&
    filters.assigned_to !== UNASSIGNED &&
    filters.assigned_to !== userId
      ? filters.assigned_to
      : '';
  const [customOwnerMode, setCustomOwnerMode] = useState(() => initialCustomOwner !== '');
  const [customOwnerDraft, setCustomOwnerDraft] = useState(() => initialCustomOwner);
  const [customOwnerInvalid, setCustomOwnerInvalid] = useState(false);
  const warehouseInputId = useId();
  const customOwnerInputId = useId();
  const rangeInputPrefix = useId();
  const firstSelect = useRef<HTMLSelectElement>(null);
  const advancedForm = useRef<HTMLFormElement>(null);

  useLayoutEffect(() => {
    if (focusAfterClear) firstSelect.current?.focus();
  }, [focusAfterClear]);

  // Each submit replaces the validation result. Reveal the first error in reading order,
  // even when the operator has since collapsed the fields containing it.
  useLayoutEffect(() => {
    const first = advancedForm.current?.querySelector<HTMLInputElement>(
      'input[aria-invalid="true"]'
    );
    if (!first) return;
    const details = first.closest('details');
    if (details) details.open = true;
    first.focus();
  }, [invalid]);

  const owner = customOwnerMode
    ? 'OTHER'
    : filters.assigned_to === undefined
      ? ''
      : filters.assigned_to === UNASSIGNED
        ? UNASSIGNED
        : filters.assigned_to === userId
          ? 'SELF'
          : 'OTHER';
  const owners: Item[] = [{ value: UNASSIGNED, name: 'Chưa có người xử lý' }];
  if (userId) owners.push({ value: 'SELF', name: 'Tôi phụ trách' });
  owners.push({ value: 'OTHER', name: 'Người xử lý khác' });

  const set = <K extends keyof WorkboxFilters>(key: K, value: WorkboxFilters[K] | '') => {
    const next = { ...filters };
    if (value === '' || value === undefined) delete next[key];
    else next[key] = value as WorkboxFilters[K];
    onChange(next);
  };

  const handleOwnerSelect = (value: string) => {
    if (value === 'OTHER') {
      setCustomOwnerMode(true);
      setCustomOwnerInvalid(false);
      return;
    }
    setCustomOwnerMode(false);
    setCustomOwnerDraft('');
    setCustomOwnerInvalid(false);
    set('assigned_to', value === 'SELF' ? (userId ?? '') : value);
  };

  const apply = (event: React.FormEvent) => {
    event.preventDefault();
    const { ranges, invalid: bad } = parseRanges(draft);
    const parsedWarehouse = parseOptionalUuidFilter(warehouseDraft);
    const whBad = parsedWarehouse === 'INVALID';
    const parsedOwner = customOwnerMode ? parseOptionalUuidFilter(customOwnerDraft) : null;
    const ownerBad = customOwnerMode && (parsedOwner === 'INVALID' || parsedOwner === null);

    setInvalid(bad);
    setWarehouseInvalid(whBad);
    setCustomOwnerInvalid(ownerBad);
    if (bad.length || whBad || ownerBad) return;

    const next = { ...filters };
    for (const key of RANGE_KEYS) delete next[key];
    if (parsedWarehouse) next.warehouse_id = parsedWarehouse;
    else delete next.warehouse_id;
    if (customOwnerMode && parsedOwner) {
      next.assigned_to = parsedOwner;
    }
    onChange({ ...next, ...ranges });
  };

  return (
    <div className="space-y-3">
      <fieldset className="min-w-0">
        <legend className="mb-2 text-sm font-semibold">Lọc ngay</legend>
        <div className="grid grid-cols-12 gap-2 sm:grid-cols-3 lg:grid-cols-5">
          <Select
            selectRef={firstSelect}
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
            onChange={(status) =>
              onChange({ ...filters, status: status as WorkboxFilters['status'] })
            }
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
            onChange={handleOwnerSelect}
          />
        </div>
      </fieldset>
      <form
        ref={advancedForm}
        className="flex flex-wrap items-end gap-x-4 gap-y-2 border-t border-(--border-subtle) pt-2"
        aria-label="Lọc nâng cao"
        onSubmit={apply}
        noValidate
      >
        <h2 className="basis-full text-sm font-semibold">Lọc nâng cao</h2>
        <div className="grid w-full gap-2 sm:flex sm:w-auto sm:flex-wrap sm:items-end">
          {customOwnerMode && (
            <div className="flex w-full flex-col gap-1 text-sm font-semibold sm:w-72">
              <label htmlFor={customOwnerInputId}>Mã người xử lý</label>
              <input
                id={customOwnerInputId}
                className="modern-input font-mono text-xs font-normal"
                autoComplete="off"
                placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
                value={customOwnerDraft}
                aria-invalid={customOwnerInvalid || undefined}
                aria-describedby={customOwnerInvalid ? `${customOwnerInputId}-error` : undefined}
                onChange={(event) => setCustomOwnerDraft(event.target.value)}
              />
              {customOwnerInvalid && (
                <p
                  id={`${customOwnerInputId}-error`}
                  className="text-xs font-normal text-(--status-risk-text)"
                >
                  Nhập đúng mã định danh người xử lý.
                </p>
              )}
            </div>
          )}
          {renderRange(COD)}
        </div>
        <details className="w-full sm:w-auto sm:open:w-full">
          <summary className="w-fit cursor-pointer rounded-sm py-1 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-(--border-focus) sm:py-2.5">
            Kho, tuổi và số lần giao thất bại
          </summary>
          <div className="grid gap-3 py-2 sm:grid-cols-3">
            <div className="flex min-w-0 flex-col gap-1 text-sm font-semibold">
              <label htmlFor={warehouseInputId}>Mã kho</label>
              <input
                id={warehouseInputId}
                className="modern-input font-mono text-xs font-normal"
                autoComplete="off"
                placeholder="Để trống để lọc mọi kho"
                value={warehouseDraft}
                aria-invalid={warehouseInvalid || undefined}
                aria-describedby={warehouseInvalid ? `${warehouseInputId}-error` : undefined}
                onChange={(event) => setWarehouseDraft(event.target.value)}
              />
              {warehouseInvalid && (
                <p
                  id={`${warehouseInputId}-error`}
                  className="text-xs font-normal text-(--status-risk-text)"
                >
                  Nhập đúng mã định danh của kho (hoặc để trống).
                </p>
              )}
            </div>
            {MORE_RANGES.map(renderRange)}
          </div>
        </details>
        <div className="flex flex-wrap gap-2">
          <button type="submit" className="btn-primary">
            Áp dụng lọc nâng cao
          </button>
          {(isFiltered(filters) ||
            warehouseDraft !== '' ||
            customOwnerMode ||
            RANGE_KEYS.some((key) => draft[key] !== '')) && (
            <button type="button" className="btn-secondary" onClick={onClear}>
              Xoá bộ lọc
            </button>
          )}
        </div>
      </form>
    </div>
  );

  function renderRange({ legend, unit, min, max }: RangePair) {
    return (
      <fieldset key={min} className="min-w-0 sm:max-w-72">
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
            const inputId = `${rangeInputPrefix}-${key}`;
            return (
              <div key={key} className="min-w-0 flex-1 space-y-1">
                <label htmlFor={inputId} className="block text-xs text-(--text-secondary)">
                  {side}
                </label>
                <input
                  id={inputId}
                  className="modern-input w-full"
                  inputMode="numeric"
                  autoComplete="off"
                  aria-label={`${legend} ${side.toLowerCase()} (${unit})`}
                  value={draft[key]}
                  aria-invalid={wrong || undefined}
                  aria-describedby={wrong ? `${inputId}-error` : undefined}
                  onChange={(event) => setDraft({ ...draft, [key]: event.target.value })}
                />
                {wrong && (
                  <p id={`${inputId}-error`} className="text-xs text-(--status-risk-text)">
                    {problem(key, draft[key])}
                  </p>
                )}
              </div>
            );
          })}
        </div>
      </fieldset>
    );
  }
}
