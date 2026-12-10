'use client';

import * as React from 'react';

import { cn } from '@/lib/utils';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';

/*
 * shadcn table parts. Inside the console shell the shared `#shell-content table` rules in
 * globals.css still paint headers, zebra rows and hover; these parts add the scroll container,
 * spacing and the nowrap/clamp helpers from DESIGN audit S6.
 */
function Table({
  className,
  containerClassName,
  ...props
}: React.ComponentProps<'table'> & { containerClassName?: string }) {
  return (
    <div
      data-slot="table-container"
      className={cn('relative w-full overflow-x-auto', containerClassName)}
    >
      <table
        data-slot="table"
        className={cn('w-full caption-bottom text-sm', className)}
        {...props}
      />
    </div>
  );
}

function TableHeader({ className, ...props }: React.ComponentProps<'thead'>) {
  return <thead data-slot="table-header" className={cn('[&_tr]:border-b', className)} {...props} />;
}

function TableBody({ className, ...props }: React.ComponentProps<'tbody'>) {
  return (
    <tbody
      data-slot="table-body"
      className={cn('[&_tr:last-child]:border-0', className)}
      {...props}
    />
  );
}

function TableFooter({ className, ...props }: React.ComponentProps<'tfoot'>) {
  return (
    <tfoot
      data-slot="table-footer"
      className={cn('border-t border-border bg-(--bg-stripe) font-medium', className)}
      {...props}
    />
  );
}

function TableRow({ className, ...props }: React.ComponentProps<'tr'>) {
  return (
    <tr
      data-slot="table-row"
      className={cn(
        'border-b border-(--border-subtle) transition-colors data-[state=selected]:bg-selected',
        className
      )}
      {...props}
    />
  );
}

function TableHead({ className, ...props }: React.ComponentProps<'th'>) {
  return (
    <th
      data-slot="table-head"
      className={cn(
        'h-10 bg-(--bg-stripe) px-4 text-left align-middle text-meta font-medium whitespace-nowrap text-(--text-secondary)',
        className
      )}
      {...props}
    />
  );
}

function TableCell({ className, ...props }: React.ComponentProps<'td'>) {
  return (
    <td data-slot="table-cell" className={cn('px-4 py-3 align-middle', className)} {...props} />
  );
}

function TableCaption({ className, ...props }: React.ComponentProps<'caption'>) {
  return (
    <caption
      data-slot="table-caption"
      className={cn('mt-3 text-meta text-muted-foreground', className)}
      {...props}
    />
  );
}

/**
 * Long cell text (names, addresses, reasons) clamped to two lines. When the text is cut, the cell
 * becomes focusable and the full text shows in a tooltip on hover or keyboard focus.
 */
function TruncateText({
  text,
  className,
  lines = 2,
}: {
  text: string;
  className?: string;
  /** 1 truncates to a single line with an ellipsis; 2 (default) clamps to two lines. */
  lines?: 1 | 2;
}) {
  const ref = React.useRef<HTMLSpanElement>(null);
  const [cut, setCut] = React.useState(false);
  React.useEffect(() => {
    const element = ref.current;
    if (!element || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      setCut(
        element.scrollHeight > element.clientHeight + 1 ||
          element.scrollWidth > element.clientWidth + 1
      );
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [text]);
  const body = (
    <span
      ref={ref}
      data-slot="truncate-text"
      tabIndex={cut ? 0 : undefined}
      className={cn(
        lines === 1 ? 'block truncate' : 'cell-clamp-2',
        cut &&
          'cursor-default rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
        className
      )}
    >
      {text}
    </span>
  );
  // The tooltip stays mounted (closed while the text fits) so the measured span never remounts.
  return (
    <Tooltip {...(cut ? {} : { open: false })}>
      <TooltipTrigger asChild>{body}</TooltipTrigger>
      <TooltipContent className="max-w-sm">{text}</TooltipContent>
    </Tooltip>
  );
}

export {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
  TruncateText,
};
