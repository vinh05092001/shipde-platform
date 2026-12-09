import React from 'react';
import type { LucideIcon } from 'lucide-react';

export function EmptyState({
  icon: Icon,
  title,
  description,
  children,
  testId,
}: {
  icon: LucideIcon;
  title: string;
  description: string;
  children: React.ReactNode;
  testId?: string;
}) {
  return (
    <section className="modern-card console-empty" data-testid={testId}>
      <Icon aria-hidden="true" size={28} className="text-(--primary)" />
      <div role="status">
        <h2 className="console-card-title">{title}</h2>
        <p className="mt-1 text-(--text-secondary)">{description}</p>
      </div>
      {children}
    </section>
  );
}
