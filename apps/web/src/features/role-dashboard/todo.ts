import type { RoleDashboard } from '@shipde/contracts';
import { formatVietnamTime } from '@/features/tracking/timestamp';
import { formatCount, formatDate } from './labels';
import type { CodMismatch, PickupsDue } from './extras-api';

export type TodoTone = 'risk' | 'warn' | 'info';
export type TodoKey = 'overdue' | 'due-soon' | 'pickups' | 'cod' | 'returns';

/** One row of "Việc cần làm ngay": a coloured count, a title, one detail line and one action. */
export interface TodoItem {
  key: TodoKey;
  tone: TodoTone;
  count: string;
  /** The exact figure, for the tooltip and assistive tech. */
  countFull: string;
  title: string;
  detail: string;
  /** Full detail for the tooltip when the line is cut. */
  hint?: string;
  href: string;
  action: string;
}

/** The count tile stays narrow: above 9.999 it shows "9.999+" and the full figure in `countFull`. */
const COUNT_CAP = 9999;
const tileCount = (n: number) => (n > COUNT_CAP ? `${formatCount(COUNT_CAP)}+` : formatCount(n));

const RANK: Record<TodoTone, number> = { risk: 0, warn: 1, info: 2 };
/** Ties keep this order: deadlines first, then today's handover, money, then returns. */
const ORDER: TodoKey[] = ['overdue', 'due-soon', 'pickups', 'cod', 'returns'];

const vnd = (n: number) => `${n < 0 ? '-' : ''}${formatCount(Math.abs(n))} ₫`;
/** `HH:mm` of an instant in Vietnam time. */
const clockOf = (iso: string) => formatVietnamTime(iso).slice(0, 5);
const dayMonth = (isoDate: string) => formatDate(isoDate).slice(0, 5);

export interface TodoSources {
  data: RoleDashboard;
  pickups: PickupsDue | null;
  cod: CodMismatch | null;
}

/**
 * D23: the work that needs someone now, built only from figures a real read returned. A source
 * that is null (not permitted, still loading or failed) adds nothing, and a zero adds nothing.
 * Sorted by urgency: risk, then warn, then info.
 */
export function buildTodos({ data, pickups, cod }: TodoSources): TodoItem[] {
  const items: TodoItem[] = [];
  const { exceptions, returns } = data;
  if (exceptions && exceptions.overdue > 0)
    items.push({
      key: 'overdue',
      tone: 'risk',
      count: tileCount(exceptions.overdue),
      countFull: formatCount(exceptions.overdue),
      title: 'Ngoại lệ quá hạn xử lý',
      detail: `Đang mở ${formatCount(exceptions.open)} ca · mới hôm nay ${formatCount(exceptions.opened_today)}`,
      href: '/exceptions?due_state=OVERDUE',
      action: 'Xử lý',
    });
  if (exceptions && exceptions.due_soon > 0)
    items.push({
      key: 'due-soon',
      tone: 'warn',
      count: tileCount(exceptions.due_soon),
      countFull: formatCount(exceptions.due_soon),
      title: 'Ngoại lệ sắp đến hạn',
      detail: 'Hạn xử lý trong 4 giờ tới',
      href: '/exceptions?due_state=DUE_SOON',
      action: 'Xem',
    });
  if (pickups && pickups.items.length > 0) {
    const first = pickups.items[0];
    const parcels = pickups.items.reduce((sum, p) => sum + p.shipment_ids.length, 0);
    const count = `${formatCount(pickups.items.length)}${pickups.more ? '+' : ''}`;
    const n = pickups.items.length;
    items.push({
      key: 'pickups',
      tone: 'warn',
      count,
      countFull: `${formatCount(n)}${pickups.more ? '+' : ''}`,
      title: 'Lấy hàng hôm nay chờ bàn giao',
      detail: `Sớm nhất ${clockOf(first.window_start)}–${clockOf(first.window_end)} · ${formatCount(parcels)} vận đơn`,
      href: '/pickups',
      action: 'Bàn giao',
    });
  }
  if (cod) {
    const mismatched = cod.short + cod.over + cod.multiple;
    if (mismatched > 0) {
      const parts = [
        cod.short > 0 && `${formatCount(cod.short)} thiếu`,
        cod.over > 0 && `${formatCount(cod.over)} thừa`,
        cod.multiple > 0 && `${formatCount(cod.multiple)} trùng sao kê`,
      ].filter(Boolean);
      const window = `${dayMonth(cod.from)}–${dayMonth(cod.to)}`;
      items.push({
        key: 'cod',
        tone: 'warn',
        count: tileCount(mismatched),
        countFull: formatCount(mismatched),
        title: 'Lệch COD cần đối soát',
        detail: `${parts.join(' · ')} · ${window}`,
        hint: `Giao từ ${formatDate(cod.from)} đến ${formatDate(cod.to)}. Chênh lệch ròng giữa tiền hãng báo và tiền thu hộ dự kiến: ${vnd(cod.differenceVnd)}.`,
        href: '/reconciliation/cod-dashboard',
        action: 'Đối soát',
      });
    }
  }
  if (returns && returns.expected > 0)
    items.push({
      key: 'returns',
      tone: 'info',
      count: tileCount(returns.expected),
      countFull: formatCount(returns.expected),
      title: 'Hàng hoàn chờ nhận',
      detail: `Đã nhận hôm nay ${formatCount(returns.received_today)}`,
      href: '/returns/expected',
      action: 'Nhận hàng',
    });
  return items.sort(
    (a, b) => RANK[a.tone] - RANK[b.tone] || ORDER.indexOf(a.key) - ORDER.indexOf(b.key)
  );
}

const WEEKDAY = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'];

export interface ChartDay {
  /** YYYY-MM-DD */
  date: string;
  /** Short weekday (T2…CN), or "Hôm nay" for the last day. */
  label: string;
  /** dd/MM */
  dayMonth: string;
  count: number;
  today: boolean;
}

/** D21: the seven daily counts with their calendar day, the last one being business_date. */
export function chartDays(businessDate: string, counts: readonly number[]): ChartDay[] {
  const end = Date.parse(`${businessDate}T00:00:00Z`);
  return counts.map((count, i) => {
    const day = new Date(end - (counts.length - 1 - i) * 86_400_000);
    const date = day.toISOString().slice(0, 10);
    const today = i === counts.length - 1;
    return {
      date,
      label: today ? 'Hôm nay' : WEEKDAY[day.getUTCDay()],
      dayMonth: dayMonth(date),
      count,
      today,
    };
  });
}

/** D22: the recipient as initials only ("Nguyễn Văn A" → "N*** V*** A***"); masked text stays. */
export function maskRecipient(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return '—';
  if (name.includes('*')) return name.trim();
  return words.map((w) => `${[...w][0]}***`).join(' ');
}
