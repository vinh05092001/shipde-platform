'use client';

import { Info } from 'lucide-react';
import { useId, useState, type ReactNode } from 'react';

export function InfoHint({
  label,
  hint,
  children,
}: {
  label: string;
  hint: string;
  children?: ReactNode;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  return (
    <div className="flex flex-wrap items-center gap-x-1">
      {children}
      <button
        type="button"
        aria-label={children ? `Thông tin: ${label}` : undefined}
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((value) => !value)}
        className="inline-flex min-h-9 min-w-9 items-center justify-center gap-1.5 rounded-md text-sm text-(--text-secondary) hover:bg-(--bg-subtle) focus-visible:outline-2"
      >
        <Info aria-hidden="true" className="h-4 w-4" />
        {!children && label}
      </button>
      <p id={id} hidden={!open} className="basis-full text-sm text-(--text-secondary)">
        {hint}
      </p>
    </div>
  );
}
