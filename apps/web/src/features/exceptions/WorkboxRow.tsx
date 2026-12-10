'use client';

import React, { useEffect, useId, useRef, useState } from 'react';
import Link from 'next/link';
import {
  AlarmClock,
  CircleCheck,
  CircleDot,
  CircleX,
  Clock,
  Hourglass,
  Phone,
  Undo2,
  UserCheck,
  MoreHorizontal,
  PackageX,
  RotateCcw,
  Route,
  Timer,
  Truck,
  TriangleAlert,
  UserPlus,
  UserX,
  type LucideIcon,
} from 'lucide-react';
import type { ExceptionWorkItem } from '@shipde/contracts';
import {
  CARRIER_LABEL,
  CARRIER_SHORT,
  DUE_BADGE,
  FINISHED,
  SHIPMENT_STATUS_LABEL,
  STATUS_LABEL,
  STATUS_TONE,
  TYPE_LABEL,
  TYPE_SHORT,
  formatAge,
  formatCod,
  formatDateTime,
  formatDueIn,
  formatDueShort,
} from './labels';

type Item = ExceptionWorkItem;

/** Who is signed in and the owner names the page or the picker carries (D27). */
export interface People {
  userId: string | null;
  name: (id: string) => string | null;
}
export const NO_PEOPLE: People = { userId: null, name: () => null };

const DUE: Record<Item['due_state'], { icon: LucideIcon; text: string; stripe: string }> = {
  OVERDUE: {
    icon: AlarmClock,
    text: 'text-(--status-risk-text)',
    stripe: 'border-l-4 border-l-(--status-risk-border)',
  },
  DUE_SOON: {
    icon: Clock,
    text: 'text-(--status-warn-text)',
    stripe: 'border-l-4 border-l-(--status-warn-border)',
  },
  ON_TRACK: {
    icon: CircleCheck,
    text: 'text-(--status-ok-text)',
    stripe: 'border-l-4 border-l-(--status-ok-border)',
  },
};
export const stripeOf = (item: Item) => DUE[item.due_state].stripe;

const TYPE_ICON: Record<Item['exception_type'], LucideIcon> = {
  PICKUP_DELAY: Timer,
  STUCK_IN_TRANSIT: Truck,
  DELIVERY_FAIL: PackageX,
  STATUS_MISMATCH: TriangleAlert,
};

export const waybillOf = (item: Item) =>
  // The contract allows an empty code; a dash keeps the cell readable.
  item.tracking_code.trim() === '' ? '—' : item.tracking_code;

/**
 * Urgency: icon and the short time left, coloured by the due state. Assistive tech reads the full
 * sentence; the exact deadline is in the tooltip.
 */
export function Due({ item, evaluatedAt }: { item: Item; evaluatedAt: string }) {
  const due = DUE[item.due_state];
  const Icon = due.icon;
  const sentence = formatDueIn(item.deadline_at, evaluatedAt);
  const spoken =
    item.due_state === 'OVERDUE' ? sentence : `${DUE_BADGE[item.due_state].label}, ${sentence}`;
  return (
    <span
      className={`inline-flex items-center gap-1.5 font-semibold whitespace-nowrap ${due.text}`}
      title={`Hạn ${formatDateTime(item.deadline_at)}`}
    >
      <Icon aria-hidden="true" className="h-4 w-4 shrink-0" />
      <span aria-hidden="true">{formatDueShort(item.deadline_at, evaluatedAt)}</span>
      <span className="sr-only">
        {spoken}. Hạn {formatDateTime(item.deadline_at)}
      </span>
    </span>
  );
}

/** Waybill code with a carrier chip; the shipment's own state is the muted second line. */
export function Waybill({ item }: { item: Item }) {
  return (
    <>
      <span className="flex items-center gap-2 whitespace-nowrap">
        <span className="font-mono">{waybillOf(item)}</span>
        <span
          className="rounded border border-(--border-subtle) bg-(--bg-subtle) px-1.5 text-xs font-semibold text-(--text-secondary)"
          title={CARRIER_LABEL[item.carrier_code]}
        >
          <span aria-hidden="true">{CARRIER_SHORT[item.carrier_code]}</span>
          <span className="sr-only">{CARRIER_LABEL[item.carrier_code]}</span>
        </span>
      </span>
      <span className="block text-xs whitespace-nowrap text-(--text-secondary)">
        <span className="sr-only">Vận đơn: </span>
        {SHIPMENT_STATUS_LABEL[item.shipment_status]}
      </span>
    </>
  );
}

/** Problem type with its icon; the case age is the muted second line. */
export function Problem({ item, evaluatedAt }: { item: Item; evaluatedAt: string }) {
  const Icon = TYPE_ICON[item.exception_type];
  return (
    <>
      <span
        className="inline-flex items-center gap-1.5 whitespace-nowrap"
        title={TYPE_LABEL[item.exception_type]}
      >
        <Icon aria-hidden="true" className="h-4 w-4 shrink-0 text-(--text-secondary)" />
        {TYPE_SHORT[item.exception_type]}
      </span>
      <span className="block text-xs whitespace-nowrap text-(--text-secondary)">
        Mở {formatAge(item.created_at, evaluatedAt)}
      </span>
    </>
  );
}

const STATUS_ICON: Record<Item['status'], LucideIcon> = {
  OPEN: CircleDot,
  ASSIGNED: UserCheck,
  CONTACTING: Phone,
  WAITING_CUSTOMER: Hourglass,
  REATTEMPT_REQUESTED: RotateCcw,
  WAITING_REATTEMPT: RotateCcw,
  RESCUED: CircleCheck,
  RETURNING: Undo2,
  RETURNED: Undo2,
  UNRESOLVED: CircleX,
};

/** Case state as a toned pill with an icon, so the meaning never rests on colour alone. */
export function StatusPill({ item }: { item: Item }) {
  const Icon = STATUS_ICON[item.status];
  return (
    <span
      className={`${STATUS_TONE[item.status]} inline-flex items-center gap-1 rounded-full px-2.5 py-1 leading-none whitespace-nowrap no-underline`}
    >
      <Icon aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
      {STATUS_LABEL[item.status]}
    </span>
  );
}

export function Attempts({ item }: { item: Item }) {
  return (
    <span
      className="inline-flex items-center gap-1 whitespace-nowrap tabular-nums"
      title={`${item.failed_attempts} lần giao thất bại`}
    >
      <RotateCcw aria-hidden="true" className="h-3.5 w-3.5 text-(--text-secondary)" />
      <span aria-hidden="true">{item.failed_attempts}</span>
      <span className="sr-only">{item.failed_attempts} lần giao thất bại</span>
    </span>
  );
}

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(-2)
    .map((part) => part[0]!.toUpperCase())
    .join('');

/** Owner as avatar initials and name; never a raw user id (D27). */
export function Owner({ item, people }: { item: Item; people: People }) {
  if (!item.assigned_to)
    return (
      <span className="inline-flex items-center gap-2 whitespace-nowrap text-(--text-secondary)">
        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-dashed border-(--border-subtle)">
          <UserX aria-hidden="true" className="h-3.5 w-3.5" />
        </span>
        <span aria-hidden="true">Chưa ai nhận</span>
        <span className="sr-only">Chưa có người xử lý</span>
      </span>
    );
  const self = people.userId !== null && item.assigned_to.toLowerCase() === people.userId;
  const known = people.name(item.assigned_to.toLowerCase());
  const label = self ? 'Tôi' : (known ?? 'Nhân viên khác');
  return (
    <span
      className="inline-flex max-w-44 items-center gap-2 whitespace-nowrap"
      // An unknown owner keeps the id out of sight; the tooltip helps support find them.
      title={known || self ? undefined : `Mã người xử lý: ${item.assigned_to}`}
    >
      <span
        aria-hidden="true"
        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-(--primary-subtle) text-xs font-semibold text-(--primary)"
      >
        {known && !self ? initials(known) : self ? 'T' : '?'}
      </span>
      <span className="truncate">{label}</span>
    </span>
  );
}

type Action = { id: string; label: string; href: string; icon: LucideIcon };

/** One primary action by state; the others go in the row menu. */
export function actionsFor(item: Item): { primary: Action; more: Action[] } {
  const id = encodeURIComponent(item.id);
  const assign = {
    id: 'assign',
    label: 'Phân công',
    href: `/exceptions/${id}/assignment`,
    icon: UserPlus,
  };
  const redeliver = {
    id: 'redeliver',
    label: 'Giao lại',
    href: `/exceptions/${id}/redelivery`,
    icon: RotateCcw,
  };
  const track = {
    id: 'track',
    label: 'Hành trình',
    href: `/shipments/${encodeURIComponent(item.shipment_id)}/tracking`,
    icon: Route,
  };
  if (FINISHED.includes(item.status)) return { primary: track, more: [assign, redeliver] };
  if (!item.assigned_to) return { primary: assign, more: [redeliver, track] };
  return { primary: redeliver, more: [assign, track] };
}

/** The row menu: a button that opens a list of links; arrows move, Escape closes (WAI menu). */
function RowMenu({ actions, waybill }: { actions: Action[]; waybill: string }) {
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const box = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const items = useRef<(HTMLAnchorElement | null)[]>([]);
  useEffect(() => {
    if (!open) return;
    items.current[0]?.focus();
    const outside = (event: MouseEvent) => {
      if (!box.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', outside);
    return () => document.removeEventListener('mousedown', outside);
  }, [open]);
  const close = () => {
    setOpen(false);
    trigger.current?.focus();
  };
  const move = (event: React.KeyboardEvent, index: number) => {
    const n = actions.length;
    const go = (i: number) => items.current[(i + n) % n]?.focus();
    if (event.key === 'ArrowDown') go(index + 1);
    else if (event.key === 'ArrowUp') go(index - 1);
    else if (event.key === 'Home') go(0);
    else if (event.key === 'End') go(n - 1);
    else if (event.key === 'Escape' || event.key === 'Tab') return close();
    else return;
    event.preventDefault();
  };
  const name = `Thao tác khác cho ${waybill}`;
  return (
    <div ref={box} className="relative">
      <button
        ref={trigger}
        type="button"
        className="flex h-8 w-8 items-center justify-center rounded-md border border-(--border-subtle) text-(--text-secondary) hover:border-(--primary) hover:text-(--primary) focus-visible:outline-2 focus-visible:outline-(--border-focus)"
        aria-label={name}
        title={name}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => setOpen((was) => !was)}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' && !open) {
            event.preventDefault();
            setOpen(true);
          }
        }}
      >
        <MoreHorizontal aria-hidden="true" className="h-4 w-4" />
      </button>
      {open && (
        <div
          id={menuId}
          role="menu"
          aria-label={name}
          className="absolute right-0 z-20 mt-1 min-w-40 rounded-lg border border-(--border-subtle) bg-(--bg-card) p-1 shadow-lg"
        >
          {actions.map((action, index) => {
            const Icon = action.icon;
            return (
              <Link
                key={action.id}
                ref={(el) => {
                  items.current[index] = el;
                }}
                role="menuitem"
                tabIndex={-1}
                href={action.href}
                className="flex items-center gap-2 rounded-md px-3 py-2 text-sm whitespace-nowrap hover:bg-(--bg-subtle) focus-visible:bg-(--bg-subtle) focus-visible:outline-2 focus-visible:outline-(--border-focus)"
                onKeyDown={(event) => move(event, index)}
              >
                <Icon aria-hidden="true" className="h-4 w-4 text-(--text-secondary)" />
                {action.label}
              </Link>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function RowActions({ item }: { item: Item }) {
  const { primary, more } = actionsFor(item);
  const waybill = waybillOf(item);
  const Icon = primary.icon;
  return (
    <div className="flex items-center justify-end gap-1">
      <Link
        href={primary.href}
        aria-label={`${primary.label} ${waybill}`}
        title={`${primary.label} ${waybill}`}
        className="inline-flex h-8 items-center gap-1.5 rounded-md border border-(--primary-border) bg-(--primary-subtle) px-2.5 text-xs font-semibold whitespace-nowrap text-(--primary) hover:border-(--primary) focus-visible:outline-2 focus-visible:outline-(--border-focus)"
      >
        <Icon aria-hidden="true" className="h-3.5 w-3.5" />
        {primary.label}
      </Link>
      <RowMenu actions={more} waybill={waybill} />
    </div>
  );
}

export function Row({
  item,
  evaluatedAt,
  people,
}: {
  item: Item;
  evaluatedAt: string;
  people: People;
}) {
  return (
    <tr data-testid={`exception-row-${item.id}`}>
      <td className={`px-3! ${stripeOf(item)}`}>
        <Due item={item} evaluatedAt={evaluatedAt} />
      </td>
      <td className="px-3!">
        <Waybill item={item} />
      </td>
      <td className="px-3!">
        <Problem item={item} evaluatedAt={evaluatedAt} />
      </td>
      <td className="px-3!">
        <StatusPill item={item} />
      </td>
      <td className="px-3! text-right font-semibold whitespace-nowrap tabular-nums">
        {formatCod(item.cod_amount)}
      </td>
      <td className="px-3! text-right">
        <Attempts item={item} />
      </td>
      <td className="px-3!">
        <Owner item={item} people={people} />
      </td>
      <td className="px-3!">
        <RowActions item={item} />
      </td>
    </tr>
  );
}

/** One case as a card below md: the same facts, stacked, at most two lines per block. */
export function Card({
  item,
  evaluatedAt,
  people,
}: {
  item: Item;
  evaluatedAt: string;
  people: People;
}) {
  return (
    <li
      data-testid={`exception-card-${item.id}`}
      className={`space-y-2 rounded-xl border border-(--border-subtle) bg-(--bg-card) p-3 ${stripeOf(item)}`}
    >
      <div className="flex items-center justify-between gap-2">
        <Due item={item} evaluatedAt={evaluatedAt} />
        <span className="font-semibold whitespace-nowrap tabular-nums">
          {formatCod(item.cod_amount)}
        </span>
      </div>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <Waybill item={item} />
        </div>
        <StatusPill item={item} />
      </div>
      <div className="flex items-start justify-between gap-2 text-sm">
        <div className="min-w-0">
          <Problem item={item} evaluatedAt={evaluatedAt} />
        </div>
        <Attempts item={item} />
      </div>
      <div className="flex items-center justify-between gap-2 border-t border-(--border-subtle) pt-2 text-sm">
        <Owner item={item} people={people} />
        <RowActions item={item} />
      </div>
    </li>
  );
}

/** Column heads, in row order. */
export const HEADS: { label: string; align?: 'right' }[] = [
  { label: 'Hạn xử lý' },
  { label: 'Vận đơn' },
  { label: 'Sự cố' },
  { label: 'Trạng thái' },
  { label: 'COD', align: 'right' },
  { label: 'Thất bại', align: 'right' },
  { label: 'Người xử lý' },
  { label: 'Thao tác', align: 'right' },
];
