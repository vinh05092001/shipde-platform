'use client';

import React, { useId, useState } from 'react';
import { ChevronDown } from 'lucide-react';

export function TechnicalDetails({ children }: { children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <div className="space-y-2">
      <button
        type="button"
        className="btn-secondary text-sm"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
      >
        Chi tiết kỹ thuật{' '}
        <ChevronDown size={16} aria-hidden="true" className={open ? 'rotate-180' : ''} />
      </button>
      <div id={id} hidden={!open} className="space-y-2 text-sm text-(--text-secondary)">
        {children}
      </div>
    </div>
  );
}
