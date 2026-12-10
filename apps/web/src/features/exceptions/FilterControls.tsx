'use client';

import React, { useLayoutEffect, useState } from 'react';
import { FilterBar, type FilterField } from '@/components/ui/FilterBar';
import type { WarehouseOption } from '@/features/shipment-list/api';
import type { WorkboxFilters } from './exceptions-api';
import type { Assignee } from './people-api';
import {
  RANGE_KEYS,
  RANGE_LIMITS,
  type RangeDraft,
  type RangeKey,
  UNASSIGNED,
  clearFilters,
  draftOf,
  parseOptionalUuidFilter,
  parseRanges,
  parseWaybillSearch,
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

/** Prefix of the shared FilterBar's ids: `exception-filter-q`, `exception-filter-chip-q`, ... */
export const FILTER_ID = 'exception-filter';

type Drafts = Partial<Record<string, string>>;

const RANGES: { legend: string; unit: string; min: RangeKey; max: RangeKey }[] = [
  { legend: 'COD', unit: '₫', min: 'cod_min', max: 'cod_max' },
  { legend: 'Tuổi ngoại lệ', unit: 'giờ', min: 'min_age_hours', max: 'max_age_hours' },
  { legend: 'Số lần giao thất bại', unit: 'lần', min: 'min_attempts', max: 'max_attempts' },
];

/** D17's fixed message: a value the API would refuse, or a max below its min. */
export function rangeProblem(key: RangeKey, text: string): string {
  const fits = /^\d+$/.test(text.trim()) && Number(text.trim()) <= RANGE_LIMITS[key];
  if (fits) return 'Phải lớn hơn hoặc bằng giá trị "Từ".';
  return `Nhập số nguyên từ 0 đến ${RANGE_LIMITS[key].toLocaleString('vi-VN')}.`;
}

const SEARCH_ERROR = {
  SHORT: 'Nhập ít nhất 3 ký tự của mã vận đơn.',
  INVALID: 'Chỉ dùng chữ, số, dấu chấm hoặc gạch ngang, tối đa 64 ký tự.',
} as const;

const options = <T extends string>(codes: readonly T[], names: Record<T, string>) =>
  codes.map((value) => ({ value, label: names[value] }));

/**
 * SCR-EXC-01 filters (Slice B4) on the shared FilterBar (FEAT-COM-11): search, type, carrier and
 * owner in the main row; urgency, state, warehouse and the D12 ranges behind "Thêm bộ lọc". Selects
 * apply on change, typed values on Enter or when the field loses focus, and only when valid (D17,
 * D21); a refused value keeps its message and sends nothing. The parent remounts this with a new
 * `key` on history navigation and on "Xóa lọc", so inputs restart from the applied filters.
 */
export function FilterControls({
  filters,
  userId,
  warehouses,
  assignees = null,
  ownerName = () => null,
  onChange,
  focusAfterClear,
}: {
  filters: WorkboxFilters;
  userId: string | null;
  /** The shop's warehouses, or null when they could not be read (a warehouse id is typed). */
  warehouses: WarehouseOption[] | null;
  /** D27: the shop's possible owners for the picker, or null (an owner id is then typed). */
  assignees?: Assignee[] | null;
  ownerName?: (id: string) => string | null;
  onChange: (filters: WorkboxFilters) => void;
  focusAfterClear: boolean;
}) {
  const [drafts, setDrafts] = useState<Drafts>({});
  const [errors, setErrors] = useState<Drafts>({});
  const otherOwner =
    filters.assigned_to !== undefined &&
    filters.assigned_to !== UNASSIGNED &&
    filters.assigned_to !== userId;
  const picker = assignees !== null;
  const [ownerMode, setOwnerMode] = useState(false);

  useLayoutEffect(() => {
    if (focusAfterClear) document.getElementById(`${FILTER_ID}-q`)?.focus();
  }, [focusAfterClear]);

  // A chip, a card or another control changed an applied value: a refused draft of that value
  // gives way to it. Adjusted while rendering, comparing with the filters this render last saw.
  const [seen, setSeen] = useState(filters);
  if (seen !== filters) {
    setSeen(filters);
    const stale = (Object.keys(drafts) as string[]).filter((id) => {
      if ((RANGE_KEYS as string[]).includes(id))
        return RANGE_KEYS.some((key) => filters[key] !== seen[key]);
      if (id === 'owner_id') return filters.assigned_to !== seen.assigned_to;
      return filters[id as keyof WorkboxFilters] !== seen[id as keyof WorkboxFilters];
    });
    if (stale.length) {
      const keep = (map: Drafts) =>
        Object.fromEntries(Object.entries(map).filter(([id]) => !stale.includes(id)));
      setDrafts(keep(drafts));
      setErrors(keep(errors));
    }
    if (filters.assigned_to !== seen.assigned_to && ownerMode && !otherOwner) setOwnerMode(false);
  }

  const apply = (patch: Partial<WorkboxFilters>, drop: (keyof WorkboxFilters)[] = []) => {
    const next = { ...filters };
    for (const key of drop) delete next[key];
    onChange({ ...next, ...patch });
  };
  const set = (key: keyof WorkboxFilters, value: string) =>
    value === '' ? apply({}, [key]) : apply({ [key]: value });
  const refuse = (ids: string[], values: Drafts, messages: Drafts) => {
    setDrafts((d) => ({
      ...Object.fromEntries(Object.entries(d).filter(([id]) => !ids.includes(id))),
      ...values,
    }));
    setErrors((e) => ({
      ...Object.fromEntries(Object.entries(e).filter(([id]) => !ids.includes(id))),
      ...messages,
    }));
  };

  const rangeDraft = (): RangeDraft => {
    const draft = draftOf(filters);
    for (const key of RANGE_KEYS) if (drafts[key] !== undefined) draft[key] = drafts[key]!;
    return draft;
  };

  const change = (id: string, value: string) => {
    if (id === 'q') {
      const parsed = parseWaybillSearch(value);
      if (parsed === 'SHORT' || parsed === 'INVALID')
        return refuse(['q'], { q: value }, { q: SEARCH_ERROR[parsed] });
      refuse(['q'], {}, {});
      if ((filters.q ?? null) !== parsed) set('q', parsed ?? '');
      return;
    }
    if ((RANGE_KEYS as string[]).includes(id)) {
      const draft = { ...rangeDraft(), [id]: value };
      const { ranges, invalid } = parseRanges(draft);
      if (invalid.length) {
        const shown = Object.fromEntries(RANGE_KEYS.map((key) => [key, draft[key]]));
        const messages = Object.fromEntries(
          invalid.map((key) => [key, rangeProblem(key, draft[key])])
        );
        return refuse(RANGE_KEYS, shown, messages);
      }
      refuse(RANGE_KEYS, {}, {});
      if (RANGE_KEYS.some((key) => ranges[key] !== filters[key])) apply(ranges, RANGE_KEYS);
      return;
    }
    if (id === 'warehouse_id' && !warehouses) {
      const parsed = parseOptionalUuidFilter(value);
      if (parsed === 'INVALID')
        return refuse(
          [id],
          { [id]: value },
          { [id]: 'Nhập đúng mã định danh của kho (hoặc để trống).' }
        );
      refuse([id], {}, {});
      if ((filters.warehouse_id ?? null) !== parsed) set('warehouse_id', parsed ?? '');
      return;
    }
    if (id === 'owner_id') {
      const parsed = parseOptionalUuidFilter(value);
      if (parsed === 'INVALID')
        return refuse([id], { [id]: value }, { [id]: 'Nhập đúng mã định danh người xử lý.' });
      refuse([id], {}, {});
      if (parsed !== null && filters.assigned_to !== parsed) set('assigned_to', parsed);
      return;
    }
    if (id === 'owner') {
      refuse(['owner_id'], {}, {});
      if (value === 'OTHER' && !picker) return setOwnerMode(true);
      setOwnerMode(false);
      return set('assigned_to', value === 'SELF' ? (userId ?? '') : value);
    }
    // A state picked here replaces the tab: the API never takes both (D20).
    if (id === 'status')
      return apply({ status: value as WorkboxFilters['status'] }, ['status_group']);
    if (id === 'type') return apply({ type: value as WorkboxFilters['type'] });
    set(id as keyof WorkboxFilters, value);
  };

  const clear = () => {
    setDrafts({});
    setErrors({});
    setOwnerMode(false);
    onChange(clearFilters(filters));
  };

  // D27: with the picker list, colleagues are picked by name; without it, an id is typed. The
  // owner in force always has an option, so its chip shows a name and never a raw id.
  const typedOwner = ownerMode && !picker;
  const appliedOwner =
    filters.assigned_to === undefined
      ? ''
      : filters.assigned_to === userId && userId
        ? 'SELF'
        : filters.assigned_to;
  const owners: { value: string; label: string }[] = [
    { value: UNASSIGNED, label: 'Chưa có người xử lý' },
  ];
  if (userId) owners.push({ value: 'SELF', label: 'Tôi phụ trách' });
  const others = (assignees ?? []).filter((person) => person.id !== userId);
  for (const person of others) owners.push({ value: person.id, label: person.name });
  const current = filters.assigned_to;
  if (otherOwner && current && !others.some((person) => person.id === current))
    owners.push({ value: current, label: ownerName(current) ?? 'Nhân viên khác' });
  if (!picker) owners.push({ value: 'OTHER', label: 'Người xử lý khác (nhập mã)' });

  const names = new Map((warehouses ?? []).map((w) => [w.id, w.name]));
  const applied = (id: string): string => {
    if ((RANGE_KEYS as string[]).includes(id)) {
      const n = filters[id as RangeKey];
      return n === undefined ? '' : String(n);
    }
    const value = filters[id as keyof WorkboxFilters];
    return value === undefined ? '' : String(value);
  };
  const field = (id: string) => ({
    id,
    name: id,
    value: drafts[id] ?? applied(id),
    error: errors[id],
  });
  const chipOf = (key: RangeKey) => {
    const n = filters[key];
    if (n === undefined) return '';
    return n.toLocaleString('vi-VN');
  };

  const fields: FilterField[] = [
    {
      ...field('q'),
      kind: 'search',
      label: 'Tìm mã vận đơn',
      placeholder: 'Ví dụ: GHN123',
      mono: true,
    },
    {
      ...field('type'),
      kind: 'select',
      label: 'Loại ngoại lệ',
      allLabel: 'Tất cả loại',
      options: options(TYPES, TYPE_LABEL),
    },
    {
      ...field('carrier_code'),
      kind: 'select',
      label: 'Hãng vận chuyển',
      allLabel: 'Tất cả hãng',
      options: options(CARRIERS, CARRIER_LABEL),
    },
    {
      id: 'owner',
      name: 'assigned_to',
      kind: 'select',
      label: 'Người xử lý',
      allLabel: 'Mọi người xử lý',
      value: typedOwner ? 'OTHER' : appliedOwner,
      appliedValue: appliedOwner,
      options: owners,
    },
  ];
  if (typedOwner)
    fields.push({
      ...field('owner_id'),
      value: drafts.owner_id ?? (otherOwner ? (filters.assigned_to ?? '') : ''),
      appliedValue: '',
      kind: 'text',
      label: 'Mã người xử lý',
      placeholder: 'xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx',
      mono: true,
    });
  fields.push(
    {
      ...field('due_state'),
      kind: 'select',
      label: 'Mức gấp',
      allLabel: 'Mọi mức gấp',
      options: DUE_STATES.map((value) => ({ value, label: DUE_BADGE[value].label })),
      advanced: true,
    },
    {
      ...field('status'),
      kind: 'select',
      label: 'Trạng thái',
      allLabel: 'Mọi trạng thái của tab',
      options: options(STATUSES, STATUS_LABEL),
      advanced: true,
    }
  );
  if (warehouses) {
    const unknown = filters.warehouse_id && !names.has(filters.warehouse_id);
    fields.push({
      ...field('warehouse_id'),
      kind: 'select',
      label: 'Kho',
      allLabel: 'Tất cả kho',
      options: [
        ...(unknown
          ? [{ value: filters.warehouse_id!, label: `Kho ${filters.warehouse_id!.slice(0, 8)}` }]
          : []),
        ...warehouses.map((w) => ({ value: w.id, label: w.name })),
      ],
      advanced: true,
    });
  } else {
    fields.push({
      ...field('warehouse_id'),
      appliedValue: filters.warehouse_id?.slice(0, 8) ?? '',
      kind: 'text',
      label: 'Mã kho',
      placeholder: 'Để trống để xem mọi kho',
      mono: true,
      advanced: true,
    });
  }
  for (const { legend, unit, min, max } of RANGES) {
    for (const [key, side] of [
      [min, 'từ'],
      [max, 'đến'],
    ] as const)
      fields.push({
        ...field(key),
        appliedValue: chipOf(key),
        kind: 'text',
        label: `${legend} ${side} (${unit})`,
        placeholder: side === 'từ' ? 'Từ' : 'Đến',
        advanced: true,
      });
  }

  return (
    <FilterBar
      label="Lọc hộp việc ngoại lệ"
      idPrefix={FILTER_ID}
      fields={fields}
      onChange={change}
      onClear={clear}
    />
  );
}
