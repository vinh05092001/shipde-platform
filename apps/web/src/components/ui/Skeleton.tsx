import React from 'react';

/** Decorative placeholder sized like the content it replaces; announce loading on the parent. */
export function Skeleton({ className = '' }: { className?: string }) {
  return <div aria-hidden="true" className={`skeleton ${className}`} />;
}
