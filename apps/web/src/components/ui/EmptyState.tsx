import React from 'react';
import type { LucideIcon } from 'lucide-react';

export interface EmptyStateProps {
  icon: LucideIcon;
  title: string;
  description: string;
  /** The next step (button or link); `children` remains supported for richer content. */
  action?: React.ReactNode;
  children?: React.ReactNode;
  /** `plain` drops the card chrome for use inside a SectionCard (no card inside a card). */
  variant?: 'card' | 'plain';
  testId?: string;
}

/** Empty list or quiet page: brand-tinted icon, what is (not) here and the next action. */
export function EmptyState({
  icon: Icon,
  title,
  description,
  action,
  children,
  variant = 'card',
  testId,
}: EmptyStateProps) {
  return (
    <section
      className={variant === 'card' ? 'modern-card console-empty' : 'console-empty'}
      data-testid={testId}
    >
      <span aria-hidden="true" className="empty-state-icon">
        <Icon size={24} />
      </span>
      <div role="status">
        <h2 className="console-card-title">{title}</h2>
        <p className="mt-1 text-(--text-secondary)">{description}</p>
      </div>
      {action}
      {children}
    </section>
  );
}
