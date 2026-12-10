import React, { useId } from 'react';
import type { LucideIcon } from 'lucide-react';

import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';

export interface SectionCardProps {
  /** Heading in the card's header strip; omit for a plain white card. */
  title?: string;
  description?: React.ReactNode;
  icon?: LucideIcon;
  /** Buttons or links on the right of the header strip. */
  actions?: React.ReactNode;
  /** 2 for page sections (default), 3 inside a titled region. */
  headingLevel?: 2 | 3;
  /** Body without inner padding, for full-bleed tables. */
  flush?: boolean;
  /** Accessible name when there is no title. */
  ariaLabel?: string;
  className?: string;
  testId?: string;
  children: React.ReactNode;
}

/**
 * White card on the tinted canvas, composed from the shadcn Card parts: optional header strip
 * (title, description, actions) and a body. The section is named by its title.
 */
export function SectionCard({
  title,
  description,
  icon: Icon,
  actions,
  headingLevel = 2,
  flush = false,
  ariaLabel,
  className,
  testId,
  children,
}: SectionCardProps) {
  const headingId = useId();
  const hasHeader = Boolean(title || actions);
  return (
    <Card asChild className={className}>
      <section
        aria-labelledby={title ? headingId : undefined}
        aria-label={title ? undefined : ariaLabel}
        data-testid={testId}
      >
        {hasHeader && (
          <CardHeader>
            {title ? (
              <div className="flex min-w-0 items-center gap-2">
                {Icon && (
                  <Icon aria-hidden="true" size={18} className="shrink-0 text-(--primary)" />
                )}
                <div className="min-w-0">
                  <CardTitle as={headingLevel === 3 ? 'h3' : 'h2'} id={headingId}>
                    {title}
                  </CardTitle>
                  {description && (
                    <CardDescription
                      className="clamp-2"
                      title={typeof description === 'string' ? description : undefined}
                    >
                      {description}
                    </CardDescription>
                  )}
                </div>
              </div>
            ) : (
              <span />
            )}
            {actions && <CardAction>{actions}</CardAction>}
          </CardHeader>
        )}
        {flush ? (
          <div className="min-w-0">{children}</div>
        ) : (
          <CardContent className="min-w-0">{children}</CardContent>
        )}
      </section>
    </Card>
  );
}
