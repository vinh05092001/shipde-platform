import React, { useId } from 'react';
import type { LucideIcon } from 'lucide-react';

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

/** White card on the tinted canvas: optional header strip (title, description, actions), body. */
export function SectionCard({
  title,
  description,
  icon: Icon,
  actions,
  headingLevel = 2,
  flush = false,
  ariaLabel,
  className = '',
  testId,
  children,
}: SectionCardProps) {
  const headingId = useId();
  const Heading = headingLevel === 3 ? 'h3' : 'h2';
  const hasHeader = Boolean(title || actions);
  return (
    <section
      className={`section-card ${className}`.trim()}
      aria-labelledby={title ? headingId : undefined}
      aria-label={title ? undefined : ariaLabel}
      data-testid={testId}
    >
      {hasHeader && (
        <div className="section-card-header">
          {title ? (
            <div className="flex min-w-0 items-center gap-2">
              {Icon && <Icon aria-hidden="true" size={18} className="shrink-0 text-(--primary)" />}
              <div className="min-w-0">
                <Heading id={headingId} className="console-card-title">
                  {title}
                </Heading>
                {description && (
                  <p
                    className="section-card-description text-meta clamp-2"
                    title={typeof description === 'string' ? description : undefined}
                  >
                    {description}
                  </p>
                )}
              </div>
            </div>
          ) : (
            <span />
          )}
          {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
        </div>
      )}
      <div className={flush ? 'min-w-0' : 'section-card-body min-w-0'}>{children}</div>
    </section>
  );
}
