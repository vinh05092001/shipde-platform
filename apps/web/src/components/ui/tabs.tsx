'use client';

import * as React from 'react';
import { Tabs as TabsPrimitive } from 'radix-ui';
import { cva, type VariantProps } from 'class-variance-authority';

import { cn } from '@/lib/utils';

/*
 * Radix tabs (roving focus with arrow keys, Home/End, aria-selected, tabpanel wiring).
 * - `line`: underlined tabs on a card edge, the status tabs with counts in DESIGN audit S5.
 * - `segmented`: a compact switch between two to four modes.
 * The selected tab uses the brand tint or underline, never a filled orange (S8).
 */
const TabsVariantContext = React.createContext<'line' | 'segmented'>('line');

function Tabs({ className, ...props }: React.ComponentProps<typeof TabsPrimitive.Root>) {
  return (
    <TabsPrimitive.Root
      data-slot="tabs"
      className={cn('flex flex-col gap-3', className)}
      {...props}
    />
  );
}

const tabsListVariants = cva('inline-flex max-w-full items-center overflow-x-auto', {
  variants: {
    variant: {
      line: 'w-full gap-1 border-b border-border',
      segmented: 'w-fit gap-1 rounded-lg border border-border bg-(--bg-subtle) p-1',
    },
  },
  defaultVariants: { variant: 'line' },
});

function TabsList({
  className,
  variant = 'line',
  ...props
}: React.ComponentProps<typeof TabsPrimitive.List> & VariantProps<typeof tabsListVariants>) {
  const resolved = variant ?? 'line';
  return (
    <TabsVariantContext.Provider value={resolved}>
      <TabsPrimitive.List
        data-slot="tabs-list"
        data-variant={resolved}
        className={cn(tabsListVariants({ variant: resolved }), className)}
        {...props}
      />
    </TabsVariantContext.Provider>
  );
}

const tabsTriggerVariants = cva(
  "group/tab inline-flex shrink-0 items-center justify-center gap-2 font-medium whitespace-nowrap text-(--text-secondary) transition-colors outline-hidden hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:pointer-events-none disabled:text-(--text-muted) [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        line: '-mb-px min-h-11 border-b-2 border-transparent px-3 data-[state=active]:border-primary data-[state=active]:text-primary',
        segmented:
          'min-h-8 rounded-md border border-transparent px-3 py-1 hover:bg-card data-[state=active]:border-selected-border data-[state=active]:bg-selected data-[state=active]:text-selected-foreground pointer-coarse:min-h-11',
      },
    },
    defaultVariants: { variant: 'line' },
  }
);

function TabsTrigger({
  className,
  count,
  children,
  ...props
}: React.ComponentProps<typeof TabsPrimitive.Trigger> & {
  /** Item count shown after the label, e.g. "Cần xử lý 12". */
  count?: number | string;
}) {
  const variant = React.useContext(TabsVariantContext);
  return (
    <TabsPrimitive.Trigger
      data-slot="tabs-trigger"
      className={cn(tabsTriggerVariants({ variant }), className)}
      {...props}
    >
      {children}
      {count !== undefined && <TabsCount>{count}</TabsCount>}
    </TabsPrimitive.Trigger>
  );
}

/** Small count pill inside a tab; tinted with the brand when its tab is selected. */
function TabsCount({ className, ...props }: React.ComponentProps<'span'>) {
  return (
    <span
      data-slot="tabs-count"
      className={cn(
        'inline-grid min-w-6 place-items-center rounded-full bg-(--bg-subtle) px-1.5 text-xs leading-5 font-semibold text-(--text-secondary) tabular-nums group-data-[state=active]/tab:bg-selected group-data-[state=active]/tab:text-selected-foreground',
        className
      )}
      {...props}
    />
  );
}

function TabsContent({ className, ...props }: React.ComponentProps<typeof TabsPrimitive.Content>) {
  return (
    <TabsPrimitive.Content
      data-slot="tabs-content"
      className={cn(
        'min-w-0 flex-1 outline-hidden focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
        className
      )}
      {...props}
    />
  );
}

export { Tabs, TabsContent, TabsCount, TabsList, TabsTrigger, tabsTriggerVariants };
