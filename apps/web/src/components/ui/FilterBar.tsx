'use client';

import React, { useEffect, useRef, useState } from 'react';
import { Search, SlidersHorizontal, X } from 'lucide-react';

import { DateRangePicker, formatDayRange } from '@/components/ui/date-range-picker';

export interface FilterOption {
  value: string;
  label: string;
  count?: number;
}

export interface FilterField {
  /** Stable key, also the DOM id suffix (`${idPrefix}-${id}`). */
  id: string;
  label: string;
  /**
   * `search` is the wide first field with a search icon; it behaves like `text`. `date-range` is one
   * DateRangePicker for two keys: `id`/`value` hold the start day, `toId`/`toValue` the end day.
   * `segments` renders the options as one radio row above the filter row.
   */
  kind: 'search' | 'select' | 'segments' | 'date' | 'text' | 'date-range';
  /** The value shown in the control (may be a refused draft that carries an `error`). */
  value: string;
  /** The value in force, for its chip; defaults to `value`. Empty means no chip. */
  appliedValue?: string;
  options?: FilterOption[];
  /** First select option, meaning "any" (value ''). */
  allLabel?: string;
  disabled?: boolean;
  /** Lives behind the "Thêm bộ lọc" disclosure. */
  advanced?: boolean;
  /** An external control, such as status tabs, owns this field. Show just its applied chip. */
  chipOnly?: boolean;
  /** Keep a text draft when focus moves away and apply it only on Enter. */
  enterOnly?: boolean;
  error?: string;
  placeholder?: string;
  /** Form field name (URL/query key) for autofill and tests. */
  name?: string;
  mono?: boolean;
  /** A screen with explicitly submitted dates can own its draft and native date input. */
  renderControl?: (inputId: string) => React.ReactNode;
  /** `date-range` only: key and value of the end day (yyyy-MM-dd). */
  toId?: string;
  toValue?: string;
  appliedToValue?: string;
  /** Preserve independently removable bounds for lists that also support one-sided filters. */
  rangeChipLabels?: { from: string; to: string };
}

export interface FilterBarProps {
  /** Accessible name of the filter form, e.g. "Lọc vận đơn". */
  label: string;
  /** Prefix for ids and test ids: `${idPrefix}-form`, `${idPrefix}-clear`, `${idPrefix}-more`. */
  idPrefix: string;
  fields: FilterField[];
  /**
   * Called when a field's value is committed: selects on change, dates once complete and settled, text and
   * search on Enter or when the field loses focus (the DOM `change` moment). The owner validates and either
   * applies the new filters at once or shows the field's `error`; there is no separate "Lọc" step.
   */
  onChange: (id: string, value: string) => void;
  /**
   * `date-range` fields: both ends change together, once per finished choice, so the owner can apply
   * them in one request. Required when a `date-range` field is present.
   */
  onRangeChange?: (fromId: string, from: string, toId: string, to: string) => void;
  /** Clears every filter ("Xóa lọc"). */
  onClear: () => void;
  /** Extra controls at the end of the main row (refresh, saved views). */
  trailing?: React.ReactNode;
  /** Custom controls for screens with their own search validation or external status tabs. */
  children?: React.ReactNode;
  onSubmit?: (event: React.FormEvent<HTMLFormElement>) => void;
  showClear?: boolean;
  className?: string;
}

const optionLabel = (field: FilterField, value: string) =>
  field.options?.find((option) => option.value === value)?.label ?? value;

/** A field's value in force; a date range counts its end day too. */
const appliedOf = (field: FilterField) =>
  field.kind === 'date-range'
    ? [field.appliedValue ?? field.value, field.appliedToValue ?? field.toValue ?? '']
        .filter(Boolean)
        .join('|')
    : (field.appliedValue ?? field.value);

const chipText = (field: FilterField) => {
  if (field.kind !== 'date-range') return optionLabel(field, field.appliedValue ?? field.value);
  const from = field.appliedValue ?? field.value;
  const to = field.appliedToValue ?? field.toValue ?? '';
  return formatDayRange({ from: from || to, to: to || from });
};

/** Text input that keeps keystrokes local and commits on Enter or blur. */
function CommitInput({
  field,
  inputId,
  describe,
  onCommit,
}: {
  field: FilterField;
  inputId: string;
  describe: Record<string, string | boolean | undefined>;
  onCommit: (value: string) => void;
}) {
  const [draft, setDraft] = useState(field.value);
  const [source, setSource] = useState(field.value);
  // A new value from the owner (clear, back navigation, applied view) replaces the local draft.
  if (field.value !== source) {
    setSource(field.value);
    setDraft(field.value);
  }
  const commit = () => {
    if (draft !== field.value || field.error) onCommit(draft);
  };
  return (
    <input
      id={inputId}
      name={field.name ?? field.id}
      type="text"
      autoComplete="off"
      className={`modern-input h-10 w-full rounded-md px-3 ${field.mono ? 'font-mono' : ''}`}
      value={draft}
      placeholder={field.placeholder}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={field.enterOnly ? undefined : commit}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          commit();
        }
      }}
      {...describe}
    />
  );
}

/** A complete, real calendar date from year 1000 on (`YYYY-MM-DD`). */
export function isCompleteDate(value: string): boolean {
  const m = /^([1-9]\d{3})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) return false;
  const [year, month, day] = m.slice(1).map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

/** Quiet time after the last keystroke before a complete date applies. */
export const DATE_COMMIT_DELAY_MS = 400;

/**
 * Date input with a local draft. Chromium reports a value per keystroke: 0002-…, 0020-… while a
 * year is typed, and 2026-12-01 then 2026-12-15 while a filled day is retyped as "1", "5". So a
 * complete plausible date applies only after DATE_COMMIT_DELAY_MS without further keys, or at once
 * on Enter or blur; anything else (a cleared field, a still-partial year) applies on Enter or blur.
 */
function DateInput({
  field,
  inputId,
  describe,
  onCommit,
}: {
  field: FilterField;
  inputId: string;
  describe: Record<string, string | boolean | undefined>;
  onCommit: (value: string) => void;
}) {
  const [draft, setDraft] = useState(field.value);
  const [source, setSource] = useState(field.value);
  if (field.value !== source) {
    setSource(field.value);
    setDraft(field.value);
  }
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // The timer reads the owner's current value and callback, not the ones at the first keystroke.
  const latest = useRef({ field, onCommit });
  useEffect(() => {
    latest.current = { field, onCommit };
  });
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    []
  );
  const commit = (value: string) => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const { field: current, onCommit: apply } = latest.current;
    if (value !== current.value || current.error) apply(value);
  };
  return (
    <input
      id={inputId}
      name={field.name ?? field.id}
      type="date"
      className="modern-input h-10 w-full rounded-md px-3"
      value={draft}
      onChange={(event) => {
        const value = event.target.value;
        setDraft(value);
        if (timer.current) clearTimeout(timer.current);
        timer.current = isCompleteDate(value)
          ? setTimeout(() => commit(value), DATE_COMMIT_DELAY_MS)
          : null;
      }}
      onBlur={() => commit(draft)}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          commit(draft);
        }
      }}
      {...describe}
    />
  );
}

/**
 * Shared list filter row: search + main selects, a "Thêm bộ lọc" disclosure for the rest, chips for
 * the filters in force (each removable) and "Xóa lọc". Every change applies on its own.
 */
export function FilterBar({
  label,
  idPrefix,
  fields,
  onChange,
  onRangeChange,
  onClear,
  trailing,
  children,
  onSubmit,
  showClear,
  className = '',
}: FilterBarProps) {
  const advanced = fields.filter((field) => field.advanced && field.kind !== 'segments');
  const active = fields
    .flatMap((field): FilterField[] => {
      if (field.kind !== 'date-range' || !field.rangeChipLabels || !field.toId) return [field];
      const bound = { kind: 'date' as const, advanced: field.advanced };
      return [
        {
          ...bound,
          id: field.id,
          label: field.rangeChipLabels.from,
          value: field.appliedValue ?? field.value,
        },
        {
          ...bound,
          id: field.toId,
          label: field.rangeChipLabels.to,
          value: field.appliedToValue ?? field.toValue ?? '',
        },
      ];
    })
    .filter((field) => appliedOf(field) !== '');
  const advancedActive = active.filter((field) => field.advanced && field.kind !== 'segments');
  const advancedError = advanced.some((field) => field.error);
  const [open, setOpen] = useState(advancedActive.length > 0);
  const showAdvanced = open || advancedError;
  const anyValue =
    active.length > 0 || fields.some((field) => field.value !== '' || Boolean(field.toValue));
  const changeRange = (field: FilterField, from: string, to: string) =>
    onRangeChange?.(field.id, from, field.toId ?? `${field.id}_to`, to);

  const control = (field: FilterField) => {
    const inputId = `${idPrefix}-${field.id}`;
    const errorId = `${inputId}-error`;
    const describe = {
      'aria-invalid': field.error ? true : undefined,
      'aria-describedby': field.error ? errorId : undefined,
    };
    let input: React.ReactNode;
    if (field.renderControl) {
      input = field.renderControl(inputId);
    } else if (field.kind === 'select') {
      input = (
        <select
          id={inputId}
          disabled={field.disabled}
          name={field.name ?? field.id}
          className="modern-input h-10 w-full rounded-md px-3"
          value={field.value}
          onChange={(event) => onChange(field.id, event.target.value)}
          {...describe}
        >
          <option value="">{field.allLabel ?? 'Tất cả'}</option>
          {field.options?.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      );
    } else if (field.kind === 'date-range') {
      input = (
        <DateRangePicker
          id={inputId}
          testId={inputId}
          label={field.label}
          value={{ from: field.value, to: field.toValue ?? '' }}
          onChange={(range) => changeRange(field, range?.from ?? '', range?.to ?? '')}
          className="h-10 w-full"
        />
      );
    } else if (field.kind === 'date') {
      input = (
        <DateInput
          field={field}
          inputId={inputId}
          describe={describe}
          onCommit={(value) => onChange(field.id, value)}
        />
      );
    } else {
      const text = (
        <CommitInput
          field={field}
          inputId={inputId}
          describe={describe}
          onCommit={(value) => onChange(field.id, value)}
        />
      );
      input =
        field.kind === 'search' ? (
          <div className="filter-bar-search-box">
            <Search aria-hidden="true" size={16} />
            {text}
          </div>
        ) : (
          text
        );
    }
    return (
      <div
        key={field.id}
        className={`filter-bar-field ${field.kind === 'search' ? 'filter-bar-search' : ''}`}
      >
        <label htmlFor={inputId}>{field.label}</label>
        {input}
        {field.error && (
          <span id={errorId} className="text-meta text-(--status-risk-text)">
            {field.error}
          </span>
        )}
      </div>
    );
  };

  return (
    <form
      aria-label={label}
      data-testid={`${idPrefix}-form`}
      className={`filter-bar ${className}`.trim()}
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit?.(event);
      }}
    >
      {fields
        .filter((field) => field.kind === 'segments')
        .map((field) => (
          <fieldset
            key={field.id}
            className="flex min-w-0 flex-wrap gap-1 border-b border-(--border-card) pb-2"
          >
            <legend className="sr-only">{field.label}</legend>
            {field.options?.map((option) => (
              <label
                key={option.value}
                className="relative flex cursor-pointer items-center gap-1.5 rounded-md px-2 py-1.5 text-sm text-(--text-secondary) has-checked:bg-(--primary-subtle) has-checked:text-(--primary) has-focus-visible:outline-2"
              >
                <input
                  className="absolute inset-0 cursor-pointer opacity-0"
                  type="radio"
                  name={`${idPrefix}-${field.id}`}
                  value={option.value}
                  checked={field.value === option.value}
                  onChange={() => onChange(field.id, option.value)}
                />
                {option.label}
                {option.count !== undefined && (
                  <span className="font-mono text-meta">{option.count}</span>
                )}
              </label>
            ))}
          </fieldset>
        ))}
      <div className="filter-bar-row">
        {children ??
          fields
            .filter((field) => !field.advanced && !field.chipOnly && field.kind !== 'segments')
            .map(control)}
        {advanced.length > 0 && (
          <button
            type="button"
            className="btn-secondary"
            aria-expanded={showAdvanced}
            aria-controls={`${idPrefix}-advanced`}
            data-testid={`${idPrefix}-more`}
            onClick={() => setOpen((value) => !value)}
          >
            <SlidersHorizontal aria-hidden="true" size={16} />
            Thêm bộ lọc
            {advancedActive.length > 0 && (
              <span className="filter-toggle-count">
                {advancedActive.length}
                <span className="sr-only"> bộ lọc đang áp dụng</span>
              </span>
            )}
          </button>
        )}
        {trailing}
      </div>
      {advanced.length > 0 && (
        <div id={`${idPrefix}-advanced`} className="filter-bar-advanced" hidden={!showAdvanced}>
          {advanced.map(control)}
        </div>
      )}
      {(showClear ?? anyValue) && (
        <div className="filter-bar-chips">
          {active.length > 0 && (
            <ul aria-label="Bộ lọc đang áp dụng" className="filter-bar-chips">
              {active.map((field) => {
                const text = `${field.label}: ${chipText(field)}`;
                return (
                  <li
                    key={field.id}
                    className="filter-chip"
                    data-testid={`${idPrefix}-chip-${field.id}`}
                  >
                    <span className={field.mono ? 'font-mono' : undefined}>{text}</span>
                    <button
                      type="button"
                      aria-label={`Bỏ lọc ${text}`}
                      title={`Bỏ lọc ${text}`}
                      onClick={() =>
                        field.kind === 'date-range'
                          ? changeRange(field, '', '')
                          : onChange(field.id, '')
                      }
                    >
                      <X aria-hidden="true" size={14} />
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
          <button
            type="button"
            className="btn-secondary"
            data-testid={`${idPrefix}-clear`}
            onClick={onClear}
          >
            <X aria-hidden="true" size={14} />
            Xóa lọc
          </button>
        </div>
      )}
    </form>
  );
}
