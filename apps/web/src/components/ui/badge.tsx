import * as React from 'react';
import { Slot } from 'radix-ui';
import { cva, type VariantProps } from 'class-variance-authority';

import { cn } from '@/lib/utils';

/**
 * shadcn Badge on the Ship Dễ status pills. `tone` picks one of the status classes (`.badge-ok`,
 * `.badge-warn`, …) so badges built from this primitive and legacy `className="badge-ok"` markup
 * match. A badge always carries text; colour never stands alone.
 */
const badgeVariants = cva(
  'whitespace-nowrap [&>svg]:pointer-events-none [&>svg]:size-3 [&>svg]:shrink-0',
  {
    variants: {
      tone: {
        ok: 'badge-ok',
        warn: 'badge-warn',
        risk: 'badge-risk',
        info: 'badge-info',
        brand: 'badge-brand',
        neutral: 'badge-neutral',
      },
    },
    defaultVariants: { tone: 'neutral' },
  }
);

type BadgeTone = NonNullable<VariantProps<typeof badgeVariants>['tone']>;

function Badge({
  className,
  tone,
  asChild = false,
  ...props
}: React.ComponentProps<'span'> & VariantProps<typeof badgeVariants> & { asChild?: boolean }) {
  const Comp = asChild ? Slot.Root : 'span';
  return <Comp data-slot="badge" className={cn(badgeVariants({ tone }), className)} {...props} />;
}

export { Badge, badgeVariants, type BadgeTone };
