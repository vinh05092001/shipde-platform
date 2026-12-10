'use client';

import React, { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { ChevronDown, Search, SlidersHorizontal, X } from 'lucide-react';
import type { WarehouseOption } from '@/features/shipment-list/api';
import type { WorkboxFilters } from './exceptions-api';
import type { Assignee } from './people-api';
import { activeChips, clearFilters, removeChip } from './filter-chips';
import {
  RANGE_KEYS,
  RANGE_LIMITS,
  type RangeDraft,
  type RangeKey,
  UNASSIGNED,
  draftOf,
  parseOptionalUuidFilter,
  parseRanges,
  parseWaybillSearch,
} from './filter-query';
import { CARRIERS, CARRIER_LABEL, TYPES, TYPE_LABEL } from './labels';

/** Typed values apply this long after the last keystroke; Enter applies at once. */
export const TYPING_DELAY_MS = 400;

type Item = { value: string; name: string };
const LABEL = 'flex min-w-0 flex-col gap-1 text-sm font-semibold';

function Select(props: {
  label: string;
  all: string;
  value: string;
  options: Item[];
  onChange: (value: string) => void;
}) {
  // The label sits beside the select, not around it: a wrapping label's text would also carry every
  // option, so "Người xử lý" would name another select through one of its options.
  const id = useId();
  return (
    <div className={LABEL}>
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

type RangePair = { legend: string; unit: string; min: RangeKey; max: RangeKey };
const RANGES: RangePair[] = [
  { legend: 'COD', unit: '₫', min: 'cod_min', max: 'cod_max' },
  { legend: 'Tuổi ngoại lệ', unit: 'giờ', min: 'min_age_hours', max: 'max_age_hours' },
  { legend: 'Số lần giao thất bại', unit: 'lần', min: 'min_attempts', max: 'max_attempts' },
];

/** D17's fixed message: a value the API would refuse, or a max below its min. */
function problem(key: RangeKey, text: string): string {
  const fits = /^\d+$/.test(text.trim()) && Number(text.trim()) <= RANGE_LIMITS[key];
  if (fits) return 'Phải lớn hơn hoặc bằng giá trị "Từ".';
  return `Nhập số nguyên từ 0 đến ${RANGE_LIMITS[key].toLocaleString('vi-VN')}.`;
}

const sameRanges = (draft: RangeDraft, filters: WorkboxFilters) => {
  const { ranges, invalid } = parseRanges(draft);
  return invalid.length === 0 && RANGE_KEYS.every((key) => ranges[key] === filters[key]);
};

/** Typed values, one timer per field: applied after a pause or on Enter, never while invalid. */
function useTyping() {
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  useEffect(() => {
    const pending = timers.current;
    return () => {
      for (const timer of pending.values()) clearTimeout(timer);
    };
  }, []);
  return (field: string, run: () => void, now = false) => {
    clearTimeout(timers.current.get(field));
    timers.current.delete(field);
    if (now) run();
    else timers.current.set(field, setTimeout(run, TYPING_DELAY_MS));
  };
}

/**
 * SCR-EXC-01 filter bar (Slice B4). Every control applies on its own: selects at once, typed
 * values after a pause or Enter and only when valid (D17, D21); a refused value is marked and sends
 * nothing. Applied filters show as removable chips with "Xóa lọc". The parent remounts this with a
 * new `key` on history navigation and on "Xóa lọc", so inputs restart from the applied filters.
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
  const ids = useId();
  // Typed values apply after a pause, so they read the filters in force then, not at the keystroke.
  const latest = useRef(filters);
  useLayoutEffect(() => {
    latest.current = filters;
  }, [filters]);
  const typing = useTyping();
  const [search, setSearch] = useState(() => filters.q ?? '');
  const [searchState, setSearchState] = useState<'ok' | 'SHORT' | 'INVALID'>('ok');
  const [draft, setDraft] = useState(() => draftOf(filters));
  const [invalid, setInvalid] = useState<RangeKey[]>([]);
  const [warehouseDraft, setWarehouseDraft] = useState(() => filters.warehouse_id ?? '');
  const [warehouseInvalid, setWarehouseInvalid] = useState(false);
  const otherOwner =
    filters.assigned_to !== undefined &&
    filters.assigned_to !== UNASSIGNED &&
    filters.assigned_to !== userId;
  const [ownerMode, setOwnerMode] = useState(otherOwner);
  const [ownerDraft, setOwnerDraft] = useState(() => (otherOwner ? filters.assigned_to! : ''));
  const [ownerInvalid, setOwnerInvalid] = useState(false);
  // Filters in force behind "Thêm bộ lọc": the warehouse and each range (a pair counts once).
  const extraCount =
    (filters.warehouse_id === undefined ? 0 : 1) +
    RANGES.filter(({ min, max }) => filters[min] !== undefined || filters[max] !== undefined)
      .length;
  const [moreOpen, setMoreOpen] = useState(extraCount > 0);
  const searchRef = useRef<HTMLInputElement>(null);
  const moreRef = useRef<HTMLDivElement>(null);
  const [focusInvalid, setFocusInvalid] = useState(0);

  useLayoutEffect(() => {
    if (focusAfterClear) searchRef.current?.focus();
  }, [focusAfterClear]);
  // Enter on a refused value moves focus to the first refused field in reading order.
  useLayoutEffect(() => {
    if (focusInvalid === 0) return;
    moreRef.current?.querySelector<HTMLInputElement>('input[aria-invalid="true"]')?.focus();
  }, [focusInvalid]);

  // A chip, a card or another control changed an applied value: the inputs follow it. Adjusted
  // while rendering (not in an effect), comparing with the filters this render last saw.
  const [seen, setSeen] = useState(filters);
  if (seen !== filters) {
    setSeen(filters);
    const typed = parseWaybillSearch(search);
    const typedQ = typed === 'SHORT' || typed === 'INVALID' ? null : typed;
    if (filters.q !== seen.q && (filters.q ?? null) !== typedQ) {
      setSearch(filters.q ?? '');
      setSearchState('ok');
    }
    if (RANGE_KEYS.some((key) => filters[key] !== seen[key]) && !sameRanges(draft, filters)) {
      setDraft(draftOf(filters));
      setInvalid([]);
    }
    if (
      filters.warehouse_id !== seen.warehouse_id &&
      parseOptionalUuidFilter(warehouseDraft) !== (filters.warehouse_id ?? null)
    ) {
      setWarehouseDraft(filters.warehouse_id ?? '');
      setWarehouseInvalid(false);
    }
    if (filters.assigned_to !== seen.assigned_to && !otherOwner && ownerMode) {
      setOwnerMode(false);
      setOwnerDraft('');
      setOwnerInvalid(false);
    }
  }

  const apply = (patch: Partial<WorkboxFilters>, drop: (keyof WorkboxFilters)[] = []) => {
    const next = { ...latest.current };
    for (const key of drop) delete next[key];
    onChange({ ...next, ...patch });
  };
  const set = <K extends keyof WorkboxFilters>(key: K, value: WorkboxFilters[K] | '') =>
    value === '' || value === undefined ? apply({}, [key]) : apply({ [key]: value });

  const typeSearch = (text: string, now = false) => {
    setSearch(text);
    typing(
      'q',
      () => {
        const parsed = parseWaybillSearch(text);
        if (parsed === 'SHORT' || parsed === 'INVALID') return setSearchState(parsed);
        setSearchState('ok');
        if ((latest.current.q ?? null) !== parsed) set('q', parsed ?? '');
      },
      now
    );
  };
  const typeRange = (next: RangeDraft, now = false) => {
    setDraft(next);
    typing(
      'ranges',
      () => {
        const { ranges, invalid: bad } = parseRanges(next);
        setInvalid(bad);
        if (bad.length) {
          if (now) setFocusInvalid((n) => n + 1);
          return;
        }
        if (sameRanges(next, latest.current)) return;
        apply(ranges, RANGE_KEYS);
      },
      now
    );
  };
  const typeWarehouse = (text: string, now = false) => {
    setWarehouseDraft(text);
    typing(
      'warehouse',
      () => {
        const parsed = parseOptionalUuidFilter(text);
        setWarehouseInvalid(parsed === 'INVALID');
        if (parsed === 'INVALID') return now ? setFocusInvalid((n) => n + 1) : undefined;
        if ((latest.current.warehouse_id ?? null) !== parsed) set('warehouse_id', parsed ?? '');
      },
      now
    );
  };
  const typeOwner = (text: string, now = false) => {
    setOwnerDraft(text);
    typing(
      'owner',
      () => {
        const parsed = parseOptionalUuidFilter(text);
        setOwnerInvalid(parsed === 'INVALID');
        if (parsed !== null && parsed !== 'INVALID' && latest.current.assigned_to !== parsed)
          set('assigned_to', parsed);
      },
      now
    );
  };
  const onEnter = (event: React.KeyboardEvent, run: () => void) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    run();
  };

  // D27: with the picker list, colleagues are picked by name; without it, an id is typed.
  const picker = assignees !== null;
  const typedOwner = ownerMode && !picker;
  const ownerValue = typedOwner
    ? 'OTHER'
    : filters.assigned_to === undefined
      ? ''
      : filters.assigned_to === UNASSIGNED
        ? UNASSIGNED
        : filters.assigned_to === userId
          ? 'SELF'
          : picker
            ? filters.assigned_to
            : 'OTHER';
  const owners: Item[] = [{ value: UNASSIGNED, name: 'Chưa có người xử lý' }];
  if (userId) owners.push({ value: 'SELF', name: 'Tôi phụ trách' });
  if (picker) {
    const others = assignees.filter((person) => person.id !== userId);
    for (const person of others) owners.push({ value: person.id, name: person.name });
    const current = filters.assigned_to;
    if (otherOwner && current && !others.some((person) => person.id === current))
      owners.push({ value: current, name: ownerName(current) ?? 'Nhân viên khác' });
  } else owners.push({ value: 'OTHER', name: 'Người xử lý khác (nhập mã)' });
  const pickOwner = (value: string) => {
    setOwnerInvalid(false);
    if (value === 'OTHER' && !picker) return setOwnerMode(true);
    setOwnerMode(false);
    setOwnerDraft('');
    set('assigned_to', value === 'SELF' ? (userId ?? '') : value);
  };

  const names = new Map((warehouses ?? []).map((w) => [w.id, w.name]));
  const chips = activeChips(filters, {
    userId,
    ownerName,
    warehouseName: (id) => names.get(id) ?? null,
  });
  const searchId = `${ids}-q`;
  const searchHint =
    searchState === 'SHORT'
      ? 'Nhập ít nhất 3 ký tự của mã vận đơn.'
      : 'Chỉ dùng chữ, số, dấu chấm hoặc gạch ngang, tối đa 64 ký tự.';

  return (
    <div className="space-y-3" data-testid="exception-filters">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-6 lg:items-end">
        <div className={`${LABEL} sm:col-span-2 lg:col-span-2`}>
          <label htmlFor={searchId}>Tìm mã vận đơn</label>
          <div className="relative">
            <Search
              aria-hidden="true"
              className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-(--text-secondary)"
            />
            <input
              id={searchId}
              ref={searchRef}
              type="search"
              className="modern-input w-full pl-9 font-mono"
              autoComplete="off"
              placeholder="Ví dụ: GHN123"
              value={search}
              aria-invalid={searchState === 'INVALID' || undefined}
              aria-describedby={searchState !== 'ok' ? `${searchId}-hint` : undefined}
              onChange={(event) => typeSearch(event.target.value)}
              onKeyDown={(event) => onEnter(event, () => typeSearch(search, true))}
            />
          </div>
          {searchState !== 'ok' && (
            <p
              id={`${searchId}-hint`}
              className={`text-xs font-normal ${searchState === 'INVALID' ? 'text-(--status-risk-text)' : 'text-(--text-secondary)'}`}
            >
              {searchHint}
            </p>
          )}
        </div>
        <Select
          label="Loại ngoại lệ"
          all="Tất cả loại"
          value={filters.type}
          options={items(TYPES, TYPE_LABEL)}
          onChange={(type) => apply({ type: type as WorkboxFilters['type'] })}
        />
        <Select
          label="Hãng vận chuyển"
          all="Tất cả hãng"
          value={filters.carrier_code ?? ''}
          options={items(CARRIERS, CARRIER_LABEL)}
          onChange={(v) => set('carrier_code', v as WorkboxFilters['carrier_code'])}
        />
        <Select
          label="Người xử lý"
          all="Mọi người xử lý"
          value={ownerValue}
          options={owners}
          onChange={pickOwner}
        />
        <button
          type="button"
          className="btn-secondary inline-flex h-10 items-center justify-center gap-2 whitespace-nowrap sm:col-span-2 lg:col-span-1"
          aria-expanded={moreOpen}
          aria-controls={`${ids}-more`}
          onClick={() => setMoreOpen((open) => !open)}
        >
          <SlidersHorizontal aria-hidden="true" className="h-4 w-4" />
          Thêm bộ lọc{extraCount > 0 ? ` (${extraCount})` : ''}
          <ChevronDown
            aria-hidden="true"
            className={`h-4 w-4 transition-transform ${moreOpen ? 'rotate-180' : ''}`}
          />
        </button>
      </div>

      {typedOwner && (
        <div className={`${LABEL} sm:max-w-md`}>
          <label htmlFor={`${ids}-owner`}>Mã người xử lý</label>
          <input
            id={`${ids}-owner`}
            className="modern-input font-mono text-xs font-normal"
            autoComplete="off"
            placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
            value={ownerDraft}
            aria-invalid={ownerInvalid || undefined}
            aria-describedby={ownerInvalid ? `${ids}-owner-error` : undefined}
            onChange={(event) => typeOwner(event.target.value)}
            onKeyDown={(event) => onEnter(event, () => typeOwner(ownerDraft, true))}
          />
          {ownerInvalid && (
            <p id={`${ids}-owner-error`} className="text-xs font-normal text-(--status-risk-text)">
              Nhập đúng mã định danh người xử lý.
            </p>
          )}
        </div>
      )}

      <div
        id={`${ids}-more`}
        ref={moreRef}
        hidden={!moreOpen}
        role="group"
        aria-label="Bộ lọc thêm"
        className="grid gap-3 rounded-xl border border-(--border-subtle) bg-(--bg-subtle) p-3 sm:grid-cols-2 lg:grid-cols-4"
      >
        {warehouses ? (
          <Select
            label="Kho"
            all="Tất cả kho"
            value={filters.warehouse_id ?? ''}
            options={[
              ...(filters.warehouse_id && !names.has(filters.warehouse_id)
                ? [{ value: filters.warehouse_id, name: `Kho ${filters.warehouse_id.slice(0, 8)}` }]
                : []),
              ...warehouses.map((w) => ({ value: w.id, name: w.name })),
            ]}
            onChange={(v) => set('warehouse_id', v)}
          />
        ) : (
          <div className={LABEL}>
            <label htmlFor={`${ids}-warehouse`}>Mã kho</label>
            <input
              id={`${ids}-warehouse`}
              className="modern-input font-mono text-xs font-normal"
              autoComplete="off"
              placeholder="Để trống để xem mọi kho"
              value={warehouseDraft}
              aria-invalid={warehouseInvalid || undefined}
              aria-describedby={warehouseInvalid ? `${ids}-warehouse-error` : undefined}
              onChange={(event) => typeWarehouse(event.target.value)}
              onKeyDown={(event) => onEnter(event, () => typeWarehouse(warehouseDraft, true))}
            />
            {warehouseInvalid && (
              <p
                id={`${ids}-warehouse-error`}
                className="text-xs font-normal text-(--status-risk-text)"
              >
                Nhập đúng mã định danh của kho (hoặc để trống).
              </p>
            )}
          </div>
        )}
        {RANGES.map(({ legend, unit, min, max }) => (
          <fieldset key={min} className="min-w-0">
            <legend className="mb-1 text-sm font-semibold">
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
                const inputId = `${ids}-${key}`;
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
                      onChange={(event) => typeRange({ ...draft, [key]: event.target.value })}
                      onKeyDown={(event) => onEnter(event, () => typeRange(draft, true))}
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
        ))}
      </div>

      {chips.length > 0 && (
        <div className="flex flex-wrap items-center gap-2" data-testid="exception-filter-chips">
          <span className="text-sm font-semibold text-(--text-secondary)">Đang lọc:</span>
          <ul className="contents">
            {chips.map((chip) => (
              <li key={chip.id}>
                <button
                  type="button"
                  className="inline-flex items-center gap-1 rounded-full border border-(--primary-border) bg-(--primary-subtle) px-3 py-1 text-sm text-(--primary) hover:border-(--primary) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--border-focus)"
                  aria-label={`Bỏ lọc ${chip.label}`}
                  data-testid={`filter-chip-${chip.id}`}
                  onClick={() => onChange(removeChip(filters, chip))}
                >
                  {chip.label}
                  <X aria-hidden="true" className="h-3.5 w-3.5" />
                </button>
              </li>
            ))}
          </ul>
          <button
            type="button"
            className="text-sm font-semibold text-(--primary) underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-(--border-focus)"
            data-testid="filter-clear"
            onClick={() => onChange(clearFilters(filters))}
          >
            Xóa lọc
          </button>
        </div>
      )}
    </div>
  );
}
