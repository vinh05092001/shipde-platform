'use client';

import * as React from 'react';
import { CalendarDays, X } from 'lucide-react';

import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Calendar } from '@/components/ui/calendar';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';

/** A committed range as civil days (yyyy-MM-dd, without a time or offset), the same shape FilterBar uses. */
export interface DayRange {
  from: string;
  to: string;
}

export type DateRangePresetId = 'today' | 'last7' | 'last30' | 'thisMonth';

export const DATE_RANGE_PRESETS: { id: DateRangePresetId; label: string }[] = [
  { id: 'today', label: 'Hôm nay' },
  { id: 'last7', label: '7 ngày' },
  { id: 'last30', label: '30 ngày' },
  { id: 'thisMonth', label: 'Tháng này' },
];

const pad = (n: number) => String(n).padStart(2, '0');

/** Local calendar day as yyyy-MM-dd (never through UTC, so 00:30 in Hà Nội stays the same day). */
export function toIsoDay(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** yyyy-MM-dd -> local Date at midnight; undefined for anything that is not a real day. */
export function parseIsoDay(value: string | null | undefined): Date | undefined {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value ?? '');
  if (!match) return undefined;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(year, month - 1, day);
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day
    ? date
    : undefined;
}

const vietnamDay = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Ho_Chi_Minh',
  year: 'numeric',
  month: 'numeric',
  day: 'numeric',
});

/** Project an instant onto the Vietnam civil day, then represent that day in the calendar grid. */
export function vietnamCalendarToday(instant: Date): Date {
  const parts = vietnamDay.formatToParts(instant);
  const part = (type: 'year' | 'month' | 'day') =>
    Number(parts.find((item) => item.type === type)?.value);
  return new Date(part('year'), part('month') - 1, part('day'));
}

/** dd/MM/yyyy, the console's one date format. */
export function formatDay(date: Date): string {
  return `${pad(date.getDate())}/${pad(date.getMonth() + 1)}/${date.getFullYear()}`;
}

/** "01/12/2026 – 10/12/2026", or the single day when both ends match; '' when incomplete. */
export function formatDayRange(range: Partial<DayRange> | null | undefined): string {
  const from = parseIsoDay(range?.from);
  const to = parseIsoDay(range?.to);
  if (!from || !to) return '';
  return range?.from === range?.to ? formatDay(from) : `${formatDay(from)} – ${formatDay(to)}`;
}

const addDays = (date: Date, days: number) =>
  new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);

/** The range a preset stands for, counted back from `today` (inclusive of today). */
export function presetRange(id: DateRangePresetId, today: Date): DayRange {
  const end = toIsoDay(today);
  switch (id) {
    case 'today':
      return { from: end, to: end };
    case 'last7':
      return { from: toIsoDay(addDays(today, -6)), to: end };
    case 'last30':
      return { from: toIsoDay(addDays(today, -29)), to: end };
    case 'thisMonth':
      return { from: toIsoDay(new Date(today.getFullYear(), today.getMonth(), 1)), to: end };
  }
}

export function matchingPreset(
  range: Partial<DayRange> | null | undefined,
  today: Date
): DateRangePresetId | undefined {
  if (!range?.from || !range.to) return undefined;
  return DATE_RANGE_PRESETS.find(({ id }) => {
    const preset = presetRange(id, today);
    return preset.from === range.from && preset.to === range.to;
  })?.id;
}

/** Selection in progress inside the open popover. Nothing reaches the caller until complete. */
export type RangeDraft = { from?: string; to?: string };

/**
 * One day click. The first click starts a range; the second completes it (an earlier day than
 * the start swaps the ends) and returns `commit`. A click after a complete range starts over.
 */
export function pickDay(draft: RangeDraft, day: string): { draft: RangeDraft; commit?: DayRange } {
  if (!draft.from || draft.to) return { draft: { from: day } };
  const [from, to] = day < draft.from ? [day, draft.from] : [draft.from, day];
  return { draft: { from, to }, commit: { from, to } };
}

function subscribeWide(onChange: () => void) {
  const query = window.matchMedia('(min-width: 768px)');
  query.addEventListener('change', onChange);
  return () => query.removeEventListener('change', onChange);
}
const wideNow = () => window.matchMedia('(min-width: 768px)').matches;
const wideOnServer = () => true;

export interface DateRangePickerProps {
  /** Committed bounds. A single bound is an open-ended filter. */
  value?: Partial<DayRange> | null;
  /** Called once per finished choice; a missing bound is "", and Xóa sends null. */
  onChange: (range: DayRange | null) => void;
  /** Visible name of the control, read with its value ("Khoảng ngày: 01/12/2026 – 10/12/2026"). */
  label?: string;
  placeholder?: string;
  id?: string;
  disabled?: boolean;
  /** Earliest and latest selectable days (yyyy-MM-dd). */
  min?: string;
  max?: string;
  /** Hide "Xóa" when a range is mandatory. */
  clearable?: boolean;
  /** Allow explicitly applying one bound. Defaults to true for optional list filters. */
  allowSingleBound?: boolean;
  /** Overrides Vietnam "today" for presets and the calendar highlight (tests, fixed reporting days). */
  today?: Date;
  align?: 'start' | 'center' | 'end';
  className?: string;
  testId?: string;
}

/**
 * Date range filter: a button showing dd/MM/yyyy – dd/MM/yyyy that opens a popover with presets
 * (Hôm nay / 7 ngày / 30 ngày / Tháng này) and a Vietnamese calendar (two months from 768px, one
 * on a phone). It commits once per finished choice, never while the user is still picking, so a
 * caller can run one request per change.
 */
export function DateRangePicker({
  value,
  onChange,
  label = 'Khoảng ngày',
  placeholder = 'Chọn khoảng ngày',
  id,
  disabled = false,
  min,
  max,
  clearable = true,
  allowSingleBound = clearable,
  today: todayProp,
  align = 'start',
  className,
  testId,
}: DateRangePickerProps) {
  const [open, setOpen] = React.useState(false);
  const [draft, setDraft] = React.useState<RangeDraft>({});
  const wide = React.useSyncExternalStore(subscribeWide, wideNow, wideOnServer);
  // Both list APIs interpret the date filters as Vietnam civil days, not browser-local days.
  const [calendarToday, setCalendarToday] = React.useState(() => vietnamCalendarToday(new Date()));
  const today = todayProp ?? calendarToday;
  const singleBound = value?.from && value.to ? undefined : parseIsoDay(value?.from || value?.to);
  const display = singleBound
    ? `${value?.from ? 'Từ' : 'Đến'} ${formatDay(singleBound)}`
    : formatDayRange(value);
  const activePreset = matchingPreset(value, today);
  const titleId = React.useId();

  const openChange = (next: boolean) => {
    // Every opening starts from the committed value; closing half-way drops the draft.
    setDraft(next && value?.from && value.to ? { from: value.from, to: value.to } : {});
    if (next) setCalendarToday(vietnamCalendarToday(new Date()));
    setOpen(next);
  };
  const commit = (range: DayRange | null) => {
    setOpen(false);
    setDraft({});
    if (range?.from === value?.from && range?.to === value?.to) return;
    if (!range && !value?.from && !value?.to) return;
    onChange(range);
  };

  const pendingDay = draft.from && !draft.to ? draft.from : undefined;
  const fromDate = parseIsoDay(draft.from);
  const toDate = parseIsoDay(draft.to);
  const minDate = parseIsoDay(min);
  const maxDate = parseIsoDay(max);
  // The month holding the chosen end (or today) is the last one shown.
  const anchor = toDate ?? fromDate ?? singleBound ?? today;
  const disabledDays = [
    ...(minDate ? [{ before: minDate }] : []),
    ...(maxDate ? [{ after: maxDate }] : []),
  ];

  return (
    <Popover open={open} onOpenChange={openChange}>
      <PopoverTrigger asChild>
        <Button
          id={id}
          variant="secondary"
          disabled={disabled}
          aria-label={`${label}: ${display || placeholder}`}
          data-testid={testId}
          data-empty={display ? undefined : true}
          className={cn('justify-start font-normal tabular-nums', className)}
        >
          <CalendarDays aria-hidden="true" className="text-(--text-muted)" />
          <span className={display ? undefined : 'text-(--text-muted)'}>
            {display || placeholder}
          </span>
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align={align}
        className="max-h-(--radix-popover-content-available-height) w-auto overflow-y-auto p-0"
        aria-labelledby={titleId}
        data-testid={testId ? `${testId}-popover` : undefined}
      >
        <h2 id={titleId} className="sr-only">
          {label}
        </h2>
        <div className="flex flex-col md:flex-row">
          <div
            role="group"
            aria-label="Chọn nhanh"
            className="flex gap-1 overflow-x-auto border-b border-border p-2 md:flex-col md:border-r md:border-b-0 md:p-3"
          >
            {DATE_RANGE_PRESETS.map((preset) => (
              <Button
                key={preset.id}
                variant="ghost"
                size="sm"
                aria-pressed={activePreset === preset.id}
                data-testid={testId ? `${testId}-preset-${preset.id}` : undefined}
                className="justify-start aria-pressed:bg-selected aria-pressed:text-selected-foreground md:w-full"
                onClick={() => commit(presetRange(preset.id, today))}
              >
                {preset.label}
              </Button>
            ))}
          </div>
          <div className="flex flex-col">
            {allowSingleBound && (
              <div
                role="group"
                aria-label="Lọc một mốc ngày"
                className="flex flex-wrap gap-1 px-3 pt-2"
              >
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={!pendingDay}
                  onClick={() => pendingDay && commit({ from: pendingDay, to: '' })}
                >
                  Chỉ từ ngày này
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={!pendingDay}
                  onClick={() => pendingDay && commit({ from: '', to: pendingDay })}
                >
                  Chỉ đến ngày này
                </Button>
              </div>
            )}
            <Calendar
              mode="range"
              numberOfMonths={wide ? 2 : 1}
              // Side by side, a neighbour month's days would repeat the selection; hide them.
              showOutsideDays={!wide}
              today={today}
              defaultMonth={
                wide ? new Date(anchor.getFullYear(), anchor.getMonth() - 1, 1) : anchor
              }
              selected={fromDate ? { from: fromDate, to: toDate } : undefined}
              onSelect={(_range, day) => {
                const next = pickDay(draft, toIsoDay(day));
                setDraft(next.draft);
                if (next.commit) commit(next.commit);
              }}
              disabled={disabledDays.length ? disabledDays : undefined}
            />
            <div className="flex min-h-12 flex-wrap items-center justify-between gap-2 border-t border-border px-3 py-2">
              <p aria-live="polite" className="text-meta text-(--text-secondary)">
                {pendingDay && fromDate
                  ? `Đã chọn ${formatDay(fromDate)} · chọn ngày thứ hai`
                  : display
                    ? `Đang lọc: ${display}`
                    : 'Chọn ngày bắt đầu và ngày kết thúc'}
              </p>
              {clearable && display && (
                <Button
                  variant="ghost"
                  size="sm"
                  data-testid={testId ? `${testId}-clear` : undefined}
                  onClick={() => commit(null)}
                >
                  <X aria-hidden="true" />
                  Xóa
                </Button>
              )}
            </div>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}
