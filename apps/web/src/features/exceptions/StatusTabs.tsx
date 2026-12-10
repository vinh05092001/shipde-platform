'use client';

import React, { useRef } from 'react';
import type { WorkboxFilters } from './exceptions-api';
import { STATUS_GROUPS, type StatusGroup } from './labels';
import type { WorkboxSummary } from './summary-api';

const GROUPS = Object.keys(STATUS_GROUPS) as StatusGroup[];

/** The tab in force: a tab group, the default "Cần xử lý", or none for a single old `status`. */
export function activeGroup(filters: WorkboxFilters): StatusGroup | null {
  if (filters.status !== '') return null;
  return filters.status_group ?? 'NEEDS_ACTION';
}

/** The filters for a tab: the default tab sends no state; a group replaces a single state (D20). */
export function withGroup(filters: WorkboxFilters, group: StatusGroup): WorkboxFilters {
  const next: WorkboxFilters = { ...filters, status: '' };
  if (group === 'NEEDS_ACTION') delete next.status_group;
  else next.status_group = group;
  return next;
}

/**
 * Status tabs with counts (D20, D22). A tablist that switches the list below: arrow keys move
 * between tabs and select them, like the other tablists of the console.
 */
export function StatusTabs({
  filters,
  summary,
  onChange,
}: {
  filters: WorkboxFilters;
  summary: WorkboxSummary | null | undefined;
  onChange: (filters: WorkboxFilters) => void;
}) {
  const active = activeGroup(filters);
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const select = (index: number) => {
    const group = GROUPS[(index + GROUPS.length) % GROUPS.length];
    onChange(withGroup(filters, group));
    refs.current[GROUPS.indexOf(group)]?.focus();
  };
  return (
    <div
      role="tablist"
      aria-label="Trạng thái xử lý"
      data-testid="exception-status-tabs"
      className="flex gap-1 overflow-x-auto border-b border-(--border-subtle)"
    >
      {GROUPS.map((group, index) => {
        const selected = group === active;
        const n = summary?.status_groups[group];
        return (
          <button
            key={group}
            ref={(el) => {
              refs.current[index] = el;
            }}
            type="button"
            role="tab"
            id={`exception-tab-${group}`}
            aria-selected={selected}
            aria-controls="exception-results"
            // With no tab selected (an old single-state link) the first tab takes focus.
            tabIndex={selected || (active === null && index === 0) ? 0 : -1}
            data-testid={`exception-tab-${group}`}
            onClick={() => onChange(withGroup(filters, group))}
            onKeyDown={(event) => {
              if (event.key === 'ArrowRight') select(index + 1);
              else if (event.key === 'ArrowLeft') select(index - 1);
              else return;
              event.preventDefault();
            }}
            className={`-mb-px flex shrink-0 items-center gap-2 border-b-2 px-3 py-2 text-sm font-semibold whitespace-nowrap focus-visible:outline-2 focus-visible:outline-(--border-focus) ${
              selected
                ? 'border-(--primary) text-(--primary)'
                : 'border-transparent text-(--text-secondary) hover:text-(--text-primary)'
            }`}
          >
            {STATUS_GROUPS[group].label}
            <span
              className={`rounded-full px-2 text-xs tabular-nums ${
                selected ? 'bg-(--primary-subtle)' : 'bg-(--bg-subtle)'
              }`}
              data-testid={`exception-tab-count-${group}`}
            >
              {n === undefined ? '—' : n.toLocaleString('vi-VN')}
            </span>
          </button>
        );
      })}
    </div>
  );
}
