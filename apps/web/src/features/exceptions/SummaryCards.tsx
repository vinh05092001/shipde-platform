'use client';

import React from 'react';
import { AlarmClock, Clock, UserX, Wallet, type LucideIcon } from 'lucide-react';
import { StatCard, type StatCardTone } from '@/components/ui/StatCard';
import type { WorkboxFilters } from './exceptions-api';
import { UNASSIGNED } from './filter-query';
import { formatCod } from './labels';
import type { WorkboxSummary } from './summary-api';

type Tone = Extract<StatCardTone, 'risk' | 'warn' | 'info'>;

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
 * The four workbox cards (D22) on the shared StatCard. Each is a toggle button: pressing it applies
 * its filter on the "Cần xử lý" tab; pressing it again removes the filter. A card at 0 is neutral;
 * colour always comes with the label.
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
          return (
            <li key={card.id} className="min-w-0">
              <StatCard
                label={card.label}
                value={summary ? card.value(summary) : '—'}
                hint={pressed ? 'Đang lọc theo mục này · bấm để bỏ' : card.hint}
                tone={summary && card.count(summary) > 0 ? card.tone : 'neutral'}
                icon={card.icon}
                pressed={pressed}
                onClick={() => onChange(card.toggle(filters))}
                testId={`summary-card-${card.id}`}
                valueTestId={`summary-value-${card.id}`}
              />
            </li>
          );
        })}
      </ul>
      {summary === null && (
        <p className="mt-2 text-meta text-(--text-secondary)" data-testid="summary-unavailable">
          Chưa tải được số liệu tóm tắt. Danh sách bên dưới vẫn dùng được.
        </p>
      )}
    </section>
  );
}
