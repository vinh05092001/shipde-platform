import React from 'react';
import type { LucideIcon } from 'lucide-react';

export interface PageHeaderProps {
  title: string;
  /** One short sentence under the title: what the page holds and for whom. */
  description?: React.ReactNode;
  /** Brand-tinted page icon beside the title. */
  icon?: LucideIcon;
  /** Optional trail above the title, for pages rendered outside the shell's breadcrumb. */
  breadcrumb?: React.ReactNode;
  filters?: React.ReactNode;
  meta?: React.ReactNode;
  /** Quieter actions (export, refresh), shown before `actions` and `primaryAction`. */
  secondaryActions?: React.ReactNode;
  actions?: React.ReactNode;
  /** The page's one primary call to action, last in the row. */
  primaryAction?: React.ReactNode;
  testId?: string;
}

/**
 * One header row: title | filters | meta (updated-at, refresh) | actions. On narrow screens the
 * title, meta and actions share the first row and the filters take a scrollable second row.
 * `description`, `icon` and `breadcrumb` add a title block; without them the markup is unchanged.
 */
export function PageHeader({
  title,
  description,
  icon: Icon,
  breadcrumb,
  filters,
  meta,
  secondaryActions,
  actions,
  primaryAction,
  testId,
}: PageHeaderProps) {
  const heading = <h1 className="text-(--text-primary)">{title}</h1>;
  const titleBlock =
    description || Icon || breadcrumb ? (
      <div className="flex min-w-0 items-center gap-3">
        {Icon && (
          <span aria-hidden="true" className="page-header-icon">
            <Icon size={20} />
          </span>
        )}
        <div className="min-w-0">
          {breadcrumb}
          {heading}
          {description && <p className="page-header-description">{description}</p>}
        </div>
      </div>
    ) : (
      heading
    );
  const hasActions = meta || secondaryActions || actions || primaryAction;
  return (
    <header className="flex flex-wrap items-center gap-x-4 gap-y-3" data-testid={testId}>
      {titleBlock}
      {filters && (
        <div className="order-last -mx-1 flex w-full min-w-0 items-center gap-2 overflow-x-auto px-1 md:order-none md:w-auto md:flex-1">
          {filters}
        </div>
      )}
      {hasActions && (
        <div className="ml-auto flex flex-wrap items-center gap-3">
          {meta}
          {secondaryActions}
          {actions}
          {primaryAction}
        </div>
      )}
    </header>
  );
}
