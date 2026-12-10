import React from 'react';
import Link from 'next/link';
import { EmptyState } from '@/components/ui/EmptyState';
import { CorrelationId } from '@/components/notifications/StatePanels';
import {
  READ_FAILURE_TEXT,
  READ_FAILURE_TITLE,
  isStaleCursor,
  readFieldMessages,
} from './read-labels';
import type { ReadFailure } from './statement-reads-api';

/**
 * A failed A2 read (D37): fixed text per kind, the correlation id and the one safe action. A
 * stale cursor restarts from the first page; `unknown` repeats the same read (a GET writes nothing).
 */
export function ReadFailurePanel({
  failure,
  onRetry,
  onRestart,
  onSignIn,
}: {
  failure: ReadFailure;
  onRetry?: () => void;
  onRestart?: () => void;
  onSignIn?: () => void;
}) {
  const lines =
    failure.kind === 'invalid'
      ? readFieldMessages(failure.fields)
      : [READ_FAILURE_TEXT[failure.kind]];
  return (
    <EmptyState
      variant="plain"
      kind={failure.kind === 'forbidden' ? 'forbidden' : 'error'}
      testId={`read-${failure.kind}`}
      title={READ_FAILURE_TITLE[failure.kind]}
      description={lines.join(' ')}
      details={failure.correlationId && <CorrelationId value={failure.correlationId} />}
    >
      {failure.kind === 'forbidden' && (
        <code className="break-all font-mono text-xs text-(--text-secondary)">
          reconciliation:import_settlement_bank
        </code>
      )}
      {failure.kind === 'unknown' && onRetry && (
        <button type="button" className="btn-secondary" onClick={onRetry}>
          Đọc lại
        </button>
      )}
      {failure.kind === 'invalid' && isStaleCursor(failure.fields) && onRestart && (
        <button type="button" className="btn-secondary" onClick={onRestart}>
          Tải lại từ trang đầu
        </button>
      )}
      {failure.kind === 'session' && (
        <Link href="/" className="btn-secondary" onClick={onSignIn}>
          Đăng nhập lại
        </Link>
      )}
    </EmptyState>
  );
}
