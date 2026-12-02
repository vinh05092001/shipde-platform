'use client';

import React from 'react';

export const FOCUS_RING =
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--border-focus)]';

/** Alert with safe client copy, the correlation id in mono, and an optional retry. */
export function Notice({
  testId,
  title,
  children,
  correlationId,
  onRetry,
}: {
  testId: string;
  title: string;
  children?: React.ReactNode;
  correlationId?: string;
  onRetry?: () => void;
}) {
  return (
    <div
      role="alert"
      data-testid={testId}
      className={`space-y-2 rounded-lg border p-4 text-sm text-[var(--text-primary)] border-[var(--status-risk-border)] bg-[var(--status-risk-bg)]`}
    >
      <p className="font-semibold">{title}</p>
      {children}
      {correlationId && (
        <p className="text-xs text-[var(--text-secondary)]">
          Mã tra cứu: <span className="font-mono">{correlationId}</span>
        </p>
      )}
      {onRetry && (
        <button type="button" className={`btn-secondary ${FOCUS_RING}`} onClick={onRetry}>
          Thử lại
        </button>
      )}
    </div>
  );
}
