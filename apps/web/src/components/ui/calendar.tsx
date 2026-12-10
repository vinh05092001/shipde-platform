'use client';

import * as React from 'react';
import { ChevronLeftIcon, ChevronRightIcon } from 'lucide-react';
import {
  DayPicker,
  getDefaultClassNames,
  type Chevron,
  type DayButton,
  type Root,
} from 'react-day-picker';
import { vi } from 'react-day-picker/locale';

import { cn } from '@/lib/utils';
import { buttonVariants } from '@/components/ui/button';

const WEEKDAY_SHORT = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'];

/** "Tháng 12/2026": the caption and grid name stay numeric like every date in the console. */
export function formatMonthCaption(date: Date): string {
  return `Tháng ${date.getMonth() + 1}/${date.getFullYear()}`;
}

/**
 * shadcn Calendar on react-day-picker with the Vietnamese locale: weeks start on Monday,
 * weekday headers T2…CN, captions "Tháng 12/2026" and Vietnamese labels for screen readers
 * ("Hôm nay, …", "đã chọn", "Đến tháng trước"). Selected days use the brand orange; the inside of
 * a range uses the light brand tint.
 */
function Calendar({
  className,
  classNames,
  showOutsideDays = true,
  formatters,
  components,
  ...props
}: React.ComponentProps<typeof DayPicker>) {
  const defaults = getDefaultClassNames();
  return (
    <DayPicker
      locale={vi}
      weekStartsOn={1}
      showOutsideDays={showOutsideDays}
      className={cn('calendar-root group/calendar bg-card p-3', className)}
      formatters={{
        formatCaption: formatMonthCaption,
        formatWeekdayName: (date) => WEEKDAY_SHORT[date.getDay()],
        ...formatters,
      }}
      labels={{ labelGrid: (date) => formatMonthCaption(date) }}
      classNames={{
        root: cn('w-fit', defaults.root),
        months: cn('relative flex flex-col gap-4 md:flex-row md:gap-6', defaults.months),
        month: cn('flex w-full flex-col gap-3', defaults.month),
        nav: cn(
          'absolute inset-x-0 top-0 flex w-full items-center justify-between gap-1',
          defaults.nav
        ),
        button_previous: cn(
          buttonVariants({ variant: 'ghost', size: 'icon-sm' }),
          'size-(--cell-size) min-h-0 p-0 aria-disabled:opacity-40',
          defaults.button_previous
        ),
        button_next: cn(
          buttonVariants({ variant: 'ghost', size: 'icon-sm' }),
          'size-(--cell-size) min-h-0 p-0 aria-disabled:opacity-40',
          defaults.button_next
        ),
        month_caption: cn(
          'flex h-(--cell-size) w-full items-center justify-center px-(--cell-size)',
          defaults.month_caption
        ),
        caption_label: cn('text-sm font-semibold select-none', defaults.caption_label),
        month_grid: 'w-full border-collapse',
        weekdays: cn('flex', defaults.weekdays),
        weekday: cn(
          'flex-1 rounded-md text-xs font-medium text-muted-foreground select-none',
          defaults.weekday
        ),
        week: cn('mt-1 flex w-full', defaults.week),
        day: cn(
          'group/day relative aspect-square h-full w-full p-0 text-center select-none',
          '[&:first-child[data-selected=true]_button]:rounded-l-md [&:last-child[data-selected=true]_button]:rounded-r-md',
          defaults.day
        ),
        range_start: cn('rounded-l-md bg-selected', defaults.range_start),
        range_middle: cn('rounded-none', defaults.range_middle),
        range_end: cn('rounded-r-md bg-selected', defaults.range_end),
        today: cn('rounded-md', defaults.today),
        outside: cn('text-(--text-muted) aria-selected:text-(--text-muted)', defaults.outside),
        disabled: cn('text-(--text-muted) opacity-50', defaults.disabled),
        hidden: cn('invisible', defaults.hidden),
        ...classNames,
      }}
      components={{
        Root: CalendarRoot,
        Chevron: CalendarChevron,
        DayButton: CalendarDayButton,
        ...components,
      }}
      {...props}
    />
  );
}

function CalendarRoot({ className, rootRef, ...props }: React.ComponentProps<typeof Root>) {
  return <div data-slot="calendar" ref={rootRef} className={className} {...props} />;
}

function CalendarChevron({
  className,
  orientation,
  size: _size,
  disabled: _disabled,
  ...props
}: React.ComponentProps<typeof Chevron>) {
  const Icon = orientation === 'left' ? ChevronLeftIcon : ChevronRightIcon;
  return <Icon aria-hidden="true" className={cn('size-4', className)} {...props} />;
}

function CalendarDayButton({
  className,
  day,
  modifiers,
  ...props
}: React.ComponentProps<typeof DayButton>) {
  const ref = React.useRef<HTMLButtonElement>(null);
  React.useEffect(() => {
    if (modifiers.focused) ref.current?.focus();
  }, [modifiers.focused]);
  const single =
    modifiers.selected && !modifiers.range_start && !modifiers.range_end && !modifiers.range_middle;
  return (
    <button
      ref={ref}
      type="button"
      data-day={day.date.toLocaleDateString('vi-VN')}
      data-selected-single={single || undefined}
      data-range-start={modifiers.range_start || undefined}
      data-range-end={modifiers.range_end || undefined}
      data-range-middle={modifiers.range_middle || undefined}
      // Today is marked only while unselected; a selected day keeps white text on orange.
      data-today={(modifiers.today && !modifiers.selected) || undefined}
      className={cn(
        'relative flex aspect-square size-auto w-full min-w-(--cell-size) items-center justify-center rounded-md text-sm leading-none tabular-nums transition-colors outline-hidden',
        'hover:bg-accent focus-visible:z-10 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring',
        'data-[today=true]:font-bold data-[today=true]:text-primary',
        'data-[range-middle=true]:rounded-none data-[range-middle=true]:bg-selected data-[range-middle=true]:text-selected-foreground',
        'data-[selected-single=true]:bg-primary data-[selected-single=true]:text-primary-foreground',
        'data-[range-start=true]:bg-primary data-[range-start=true]:text-primary-foreground data-[range-end=true]:bg-primary data-[range-end=true]:text-primary-foreground',
        'disabled:pointer-events-none',
        className
      )}
      {...props}
    />
  );
}

export { Calendar, CalendarDayButton };
