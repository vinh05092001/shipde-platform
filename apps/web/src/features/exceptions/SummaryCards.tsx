'use client';

import React from 'react';
import { AlarmClock, Clock, UserX, Wallet, type LucideIcon } from 'lucide-react';
import type { WorkboxFilters } from './exceptions-api';
import { UNASSIGNED } from './filter-query';
import { formatCod } from './labels';
import type { WorkboxSummary } from './summary-api';

type Tone = 'risk' | 'warn' | 'neutral' | 'info';

const TONE: Record<Tone, { border: string; icon: string }> = {
  risk: { border: 'border-(--status-risk-border)', icon: 'text-(--status-risk-text)' },
  warn: { border: 'border-(--status-warn-border)', icon: 'text-(--status-warn-text)' },
  info: { border: 'border-(--primary-border)', icon: 'text-(--primary)' },
  neutral: { border: 'border-(--border-subtle)', icon: 'text-(--text-secondary)' },
};

export interface SummaryCard {
  id: 'overdue' | 'due-soon' | 'unassigned' | 'cod';
  label: string;
  hint: string;
  icon: LucideIcon;
  tone: Tone;
  value: (summary: WorkboxSummary) => string;
  /** Whether the card's filter is the one in force. */
  active: (filters: WorkboxFilters) => boolean;
  /** The filters after a click: the card's filter on, or off when it was already on. */
  toggle: (filters: WorkboxFilters) => WorkboxFilters;
}

const without = (filters: WorkboxFilters, key: keyof WorkboxFilters): WorkboxFilters => {
  const next = { ...filters };
  delete next[key];
  return next;
};
/** Cards count open cases (D22), so turning one on also returns to the "Cần xử lý" tab. */
const openWith = (filters: WorkboxFilters, extra: Partial<WorkboxFilters>): WorkboxFilters => ({
  ...without(filters, 'status_group'),
  status: '',
  ...extra,
});
const count = (n: number) => n.toLocaleString('vi-VN');

export const SUMMARY_CARDS: SummaryCard[] = [
  {
    id: 'overdue',
    label: 'Quá hạn',
    hint: 'Đã quá hạn xử lý, cần làm ngay',
    icon: AlarmClock,
    tone: 'risk',
    value: (s) => count(s.due_states.OVERDUE),
    active: (f) => f.due_state === 'OVERDUE',
    toggle: (f) =>
      f.due_state === 'OVERDUE' ? without(f, 'due_state') : openWith(f, { due_state: 'OVERDUE' }),
  },
  {
    id: 'due-soon',
    label: 'Sắp đến hạn',
    hint: 'Hết hạn trong 4 giờ tới',
    icon: Clock,
    tone: 'warn',
    value: (s) => count(s.due_states.DUE_SOON),
    active: (f) => f.due_state === 'DUE_SOON',
    toggle: (f) =>
      f.due_state === 'DUE_SOON' ? without(f, 'due_state') : openWith(f, { due_state: 'DUE_SOON' }),
  },
  {
    id: 'unassigned',
    label: 'Chưa có người xử lý',
    hint: 'Chưa ai nhận việc',
    icon: UserX,
    tone: 'neutral',
    value: (s) => count(s.unassigned),
    active: (f) => f.assigned_to === UNASSIGNED,
    toggle: (f) =>
      f.assigned_to === UNASSIGNED
        ? without(f, 'assigned_to')
        : openWith(f, { assigned_to: UNASSIGNED }),
  },
  {
    id: 'cod',
    label: 'Tổng COD đang treo',
    hint: 'Tiền thu hộ của các đơn đang gặp sự cố',
    icon: Wallet,
    tone: 'info',
    value: (s) => formatCod(s.open_cod_total),
    // The card lists the cases that hold COD: at least 1 ₫.
    active: (f) => f.cod_min === 1 && f.cod_max === undefined,
    toggle: (f) =>
      f.cod_min === 1 && f.cod_max === undefined
        ? without(f, 'cod_min')
        : openWith(without(f, 'cod_max'), { cod_min: 1 }),
  },
];

/**
 * The four workbox cards (D22). Each is a toggle button: pressing it applies its filter on the
 * "Cần xử lý" tab; pressing it again removes the filter. Colour always comes with the label.
 */
export function SummaryCards({
  summary,
  filters,
  onChange,
}: {
  /** `undefined` while loading, `null` when the counts could not be read. */
  summary: WorkboxSummary | null | undefined;
  filters: WorkboxFilters;
  onChange: (filters: WorkboxFilters) => void;
}) {
  return (
    <section aria-label="Tóm tắt ngoại lệ đang mở" data-testid="exception-summary">
      <ul className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {SUMMARY_CARDS.map((card) => {
          const pressed = card.active(filters);
          const tone = TONE[card.tone];
          const Icon = card.icon;
          const value = summary ? card.value(summary) : '—';
          return (
            <li key={card.id} className="min-w-0">
              <button
                type="button"
                data-testid={`summary-card-${card.id}`}
                aria-pressed={pressed}
                aria-busy={summary === undefined || undefined}
                onClick={() => onChange(card.toggle(filters))}
                className={`flex h-full w-full flex-col gap-1 rounded-xl border bg-(--bg-card) p-3 text-left transition-colors hover:bg-(--bg-subtle) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--border-focus) sm:p-4 ${tone.border} ${pressed ? 'border-2 bg-(--bg-subtle)' : ''}`}
              >
                <span className="flex items-center justify-between gap-2 text-sm font-semibold text-(--text-secondary)">
                  {card.label}
                  <Icon aria-hidden="true" className={`h-4 w-4 shrink-0 ${tone.icon}`} />
                </span>
                <span
                  className="text-xl font-bold tabular-nums text-(--text-primary) sm:text-2xl"
                  data-testid={`summary-value-${card.id}`}
                >
                  {value}
                </span>
                <span className="text-xs text-(--text-secondary) max-sm:hidden">{card.hint}</span>
                {pressed && (
                  <span className="text-xs font-semibold text-(--primary)">Đang lọc</span>
                )}
              </button>
            </li>
          );
        })}
      </ul>
      {summary === null && (
        <p className="mt-2 text-xs text-(--text-secondary)" data-testid="summary-unavailable">
          Chưa tải được số liệu tóm tắt. Danh sách bên dưới vẫn dùng được.
        </p>
      )}
    </section>
  );
}
