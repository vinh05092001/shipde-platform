'use client';

import React from 'react';
import Link from 'next/link';
import { SignInPanel } from '@/components/notifications/StatePanels';
import { EmptyState } from '@/components/ui/EmptyState';
import { SectionCard } from '@/components/ui/SectionCard';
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
  const forbidden = failure.kind === 'forbidden';
  const goBack = failure.kind === 'not-found' && onBack;
  return (
    <SectionCard>
      <EmptyState
        variant="plain"
        kind={forbidden ? 'forbidden' : 'error'}
        testId={`state-${failure.kind}`}
        title={
          forbidden
            ? 'Bạn không có quyền xem nội dung này (403)'
            : failure.kind === 'not-found'
              ? 'Không tìm thấy'
              : title
        }
        description={FAILURE_TEXT[failure.kind]}
        details={
          failure.correlationId && (
            <>
              Mã tra cứu: <code className="break-all">{failure.correlationId}</code>
            </>
          )
        }
        action={
          <div className="flex flex-wrap justify-center gap-2">
            {forbidden && (
              <Link href="/" className="btn-secondary">
                Về trang chủ
              </Link>
            )}
            <button type="button" className="btn-secondary" onClick={goBack || onRetry}>
              {forbidden ? 'Kiểm tra lại quyền' : goBack ? 'Chọn lại kỳ' : 'Thử lại'}
            </button>
          </div>
        }
      />
    </SectionCard>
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
