import React from 'react';
import { CheckCircle2 } from 'lucide-react';

/** One line and at most one primary action (plus an optional quiet link). */
export function EmptyState({
  title,
  action,
  secondary,
  testId,
}: {
  title: string;
  action?: React.ReactNode;
  secondary?: React.ReactNode;
  testId?: string;
}) {
  return (
    <div
      role="status"
      data-testid={testId}
      className="modern-card flex flex-wrap items-center gap-x-4 gap-y-3 px-5 py-4"
    >
      <p className="flex items-center gap-2 font-semibold text-(--text-primary)">
        <CheckCircle2 aria-hidden="true" className="h-5 w-5 text-(--status-ok-text)" />
        {title}
      </p>
      {(action || secondary) && (
        <div className="flex flex-wrap items-center gap-3 sm:ml-auto">
          {action}
          {secondary}
        </div>
      )}
    </div>
  );
}
