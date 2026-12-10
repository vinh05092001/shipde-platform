import React from 'react';

import { cn } from '@/lib/utils';

/**
 * Decorative placeholder sized like the content it replaces; announce loading on the parent.
 * The shadcn `skeleton` primitive: the `.skeleton` class shimmers only when motion is allowed.
 */
export function Skeleton({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div aria-hidden="true" data-slot="skeleton" className={cn('skeleton', className)} {...props} />
  );
}
