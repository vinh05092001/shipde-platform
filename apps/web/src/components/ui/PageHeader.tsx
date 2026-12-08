import React from 'react';

/**
 * One header row: title | filters | meta (updated-at, refresh) | actions. On narrow screens the
 * title, meta and actions share the first row and the filters take a scrollable second row.
 */
export function PageHeader({
  title,
  filters,
  meta,
  actions,
}: {
  title: string;
  filters?: React.ReactNode;
  meta?: React.ReactNode;
  actions?: React.ReactNode;
}) {
  return (
    <header className="flex flex-wrap items-center gap-x-4 gap-y-3">
      <h1 className="text-2xl font-bold text-(--text-primary)">{title}</h1>
      {filters && (
        <div className="order-last -mx-1 flex w-full min-w-0 items-center gap-2 overflow-x-auto px-1 md:order-none md:w-auto md:flex-1">
          {filters}
        </div>
      )}
      {(meta || actions) && (
        <div className="ml-auto flex items-center gap-3">
          {meta}
          {actions}
        </div>
      )}
    </header>
  );
}
