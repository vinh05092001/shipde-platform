'use client';

import React from 'react';
import { CorrelationId, ForbiddenPanel, SignInPanel } from '@/components/notifications/StatePanels';
import type { BatchReadError } from './batch-api';
import { FAILURE_TEXT } from './labels';

/** D24: one state per failure kind, fixed text and the lookup code; never the server's text. */
export function ReadFailure({
  failure,
  title,
  onRetry,
  onBack,
}: {
  failure: BatchReadError;
  title: string;
  onRetry: () => void;
  onBack?: () => void;
}) {
  if (failure.kind === 'session') return <SignInPanel />;
  if (failure.kind === 'forbidden')
    return (
      <ForbiddenPanel
        message={FAILURE_TEXT.forbidden}
        correlationId={failure.correlationId}
        links={[{ href: '/', label: 'Về trang chủ' }]}
        onRetry={onRetry}
      />
    );
  const notFound = failure.kind === 'not-found';
  return (
    <section
      role="alert"
      data-testid={`state-${failure.kind}`}
      className="modern-card space-y-3 p-5"
    >
      <h2 className="font-semibold">{notFound ? 'Không tìm thấy' : title}</h2>
      <p className="text-sm text-(--text-secondary)">{FAILURE_TEXT[failure.kind]}</p>
      <CorrelationId value={failure.correlationId} />
      {notFound && onBack ? (
        <button type="button" className="btn-secondary" onClick={onBack}>
          Chọn lại kỳ
        </button>
      ) : (
        <button type="button" className="btn-secondary" onClick={onRetry}>
          Thử lại
        </button>
      )}
    </section>
  );
}

/** Previous/next for a page-sized list without a total count: next only after a full page. */
export function Pager({
  page,
  full,
  label,
  onPage,
}: {
  page: number;
  full: boolean;
  label: string;
  onPage: (page: number) => void;
}) {
  if (page === 1 && !full) return null;
  return (
    <nav aria-label={label} className="flex items-center justify-end gap-2 text-sm">
      <button
        type="button"
        className="btn-secondary"
        disabled={page === 1}
        onClick={() => onPage(page - 1)}
      >
        Trang trước
      </button>
      <span aria-current="page">Trang {page}</span>
      <button
        type="button"
        className="btn-secondary"
        disabled={!full}
        onClick={() => onPage(page + 1)}
      >
        Trang sau
      </button>
    </nav>
  );
}
