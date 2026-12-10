'use client';

import React from 'react';
import { AlarmClock, Check, Clock, UserX, Wallet, type LucideIcon } from 'lucide-react';
import type { WorkboxFilters } from './exceptions-api';
import { UNASSIGNED } from './filter-query';
import { formatCod } from './labels';
import type { WorkboxSummary } from './summary-api';

type Tone = 'risk' | 'warn' | 'neutral' | 'info';

/** The semantic left tone bar and icon chip, as the dashboard StatTile uses them. */
const TONE: Record<Tone, { bar: string; icon: string }> = {
  risk: {
    bar: 'border-l-(--status-risk-border)',
    icon: 'bg-(--status-risk-bg) text-(--status-risk-text)',
  },
  warn: {
    bar: 'border-l-(--status-warn-border)',
    icon: 'bg-(--status-warn-bg) text-(--status-warn-text)',
  },
  info: {
    bar: 'border-l-(--status-info-border)',
    icon: 'bg-(--status-info-bg) text-(--status-info-text)',
  },
  neutral: { bar: 'border-l-(--border-subtle)', icon: 'bg-(--bg-subtle) text-(--text-secondary)' },
};

export interface SummaryCard {
  id: 'overdue' | 'due-soon' | 'unassigned' | 'cod';
  label: string;
  hint: string;
  icon: LucideIcon;
  tone: Tone;
  value: (summary: WorkboxSummary) => string;
  /** The figure behind the value; a card at 0 shows the neutral tone. */
  count: (summary: WorkboxSummary) => number;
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
    count: (s) => s.due_states.OVERDUE,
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
    count: (s) => s.due_states.DUE_SOON,
    active: (f) => f.due_state === 'DUE_SOON',
    toggle: (f) =>
      f.due_state === 'DUE_SOON' ? without(f, 'due_state') : openWith(f, { due_state: 'DUE_SOON' }),
  },
  {
    id: 'unassigned',
    label: 'Chưa có người xử lý',
    hint: 'Chưa ai nhận việc',
    icon: UserX,
    tone: 'warn',
    value: (s) => count(s.unassigned),
    count: (s) => s.unassigned,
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
    count: (s) => s.open_cod_total,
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
          const tone = TONE[summary && card.count(summary) > 0 ? card.tone : 'neutral'];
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
                className={`flex h-full w-full flex-col gap-1 rounded-xl border border-l-4 bg-(--bg-card) p-3 text-left shadow-sm transition hover:shadow-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--border-focus) sm:p-4 ${tone.bar} ${pressed ? 'border-(--primary) ring-2 ring-(--primary)' : 'border-(--border-subtle)'}`}
              >
                <span className="flex items-center justify-between gap-2 text-sm font-semibold text-(--text-secondary)">
                  {card.label}
                  <span
                    aria-hidden="true"
                    className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${tone.icon}`}
                  >
                    <Icon className="h-4 w-4" />
                  </span>
                </span>
                <span
                  className="text-xl font-bold tabular-nums text-(--text-primary) sm:text-2xl"
                  data-testid={`summary-value-${card.id}`}
                >
                  {value}
                </span>
                <span className="text-xs text-(--text-secondary) max-sm:hidden">{card.hint}</span>
                {pressed && (
                  <span className="inline-flex w-fit items-center gap-1 rounded-full bg-(--primary-subtle) px-2 py-0.5 text-xs font-semibold text-(--primary)">
                    <Check aria-hidden="true" className="h-3 w-3" />
                    Đang lọc · bấm để bỏ
                  </span>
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
