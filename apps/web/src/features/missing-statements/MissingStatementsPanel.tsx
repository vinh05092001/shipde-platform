'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { MissingStatementItem } from '@shipde/contracts';
import {
  CorrelationId,
  ForbiddenPanel,
  LoadingPanel,
} from '@/components/notifications/StatePanels';
import { RISK, WARN } from '../shipment-drafts/DraftOutcome';
import { fetchMissingStatements, ListError, type ListPage } from './api';
import { mergeRows, summarize } from './counts';
import { FAILURE_TEXT } from './labels';
import { MissingStatementHistorySheet } from './MissingStatementHistorySheet';
import { MissingStatementsTable, StateCards } from './MissingStatementsTable';

interface Loaded {
  kind: 'loaded';
  rows: MissingStatementItem[];
  page: number;
  hasMore: boolean;
  correlationId: string;
  /** D17: a failed "Tải thêm" keeps the rows and retries only that page. */
  more: 'idle' | 'pending' | ListError;
}
type View = { kind: 'loading' } | { kind: 'failed'; error: ListError } | Loaded;

function Failure({ error, onRetry }: { error: ListError; onRetry: () => void }) {
  return (
    <div role="alert" className={RISK} data-testid={`missing-error-${error.kind}`}>
      <p>{FAILURE_TEXT[error.kind]}</p>
      <CorrelationId value={error.correlationId} />
      {error.kind !== 'expired' && (
        <button type="button" className="btn-secondary mt-2" onClick={onRetry}>
          Thử lại
        </button>
      )}
    </div>
  );
}

/** SCR-AUD-01 six missing states (FEAT-MIS-01 Slice B, D14–D18). Read-only. */
export function MissingStatementsPanel(props: { token: string; onExpired: () => void }) {
  const { token, onExpired } = props;
  const [view, setView] = useState<View>({ kind: 'loading' });
  const [selected, setSelected] = useState<MissingStatementItem | null>(null);
  const alive = useRef<AbortController | null>(null);

  const request = useCallback(
    (page: number) => {
      alive.current?.abort();
      const controller = new AbortController();
      alive.current = controller;
      const onStatus = (status: number) => status === 401 && onExpired();
      fetchMissingStatements(token, page, onStatus, controller.signal).then(
        (next: ListPage) => {
          if (controller.signal.aborted) return;
          setView((v) => ({
            kind: 'loaded',
            rows: mergeRows(page === 1 || v.kind !== 'loaded' ? [] : v.rows, next.items),
            page,
            hasMore: next.hasMore,
            correlationId: next.correlationId,
            more: 'idle',
          }));
        },
        (caught: unknown) => {
          if (controller.signal.aborted) return;
          const error = caught instanceof ListError ? caught : new ListError('unknown', null);
          setView((v) =>
            page === 1 || v.kind !== 'loaded' ? { kind: 'failed', error } : { ...v, more: error }
          );
        }
      );
    },
    [token, onExpired]
  );

  /** User-triggered reads show their pending state first; the mount read starts from 'loading'. */
  const load = useCallback(
    (page: number) => {
      if (page === 1) {
        setSelected(null);
        setView({ kind: 'loading' });
      } else setView((v) => (v.kind === 'loaded' ? { ...v, more: 'pending' } : v));
      request(page);
    },
    [request]
  );

  useEffect(() => {
    request(1);
    return () => alive.current?.abort();
  }, [request]);

  if (view.kind === 'loading') return <LoadingPanel label="Đang tải vận đơn chưa có bảng kê…" />;
  if (view.kind === 'failed' && view.error.kind === 'forbidden')
    return (
      <ForbiddenPanel
        message={FAILURE_TEXT.forbidden}
        correlationId={view.error.correlationId}
        links={[{ href: '/', label: 'Về trang tổng quan' }]}
      />
    );
  if (view.kind === 'failed') return <Failure error={view.error} onRetry={() => load(1)} />;

  const summary = summarize(view.rows, view.hasMore);
  const overdue = summary.counts.OVERDUE_MISSING_COD_SUSPECTED;
  const pending = view.more === 'pending';
  return (
    <div className="space-y-4" data-testid="missing-loaded-view">
      {overdue > 0 && (
        <p role="alert" className={RISK} data-testid="missing-overdue-alert">
          {overdue} vận đơn đã quá ngày chuyển tiền dự kiến mà hãng chưa báo: nghi thiếu COD, cần
          kiểm tra với hãng.
        </p>
      )}
      <StateCards summary={summary} />
      {view.rows.length === 0 ? (
        <p className={WARN} data-testid="missing-empty">
          Không có vận đơn đã giao nào mà hãng chưa báo trên bảng kê đã khớp.
        </p>
      ) : (
        <MissingStatementsTable rows={view.rows} onHistory={setSelected} />
      )}
      {view.more instanceof ListError && (
        <Failure error={view.more} onRetry={() => load(view.page + 1)} />
      )}
      <div className="flex flex-wrap items-center gap-2">
        {view.hasMore && !(view.more instanceof ListError) && (
          <button
            type="button"
            className="btn-primary"
            data-testid="missing-more"
            disabled={pending}
            aria-busy={pending}
            onClick={() => load(view.page + 1)}
          >
            {pending ? 'Đang tải thêm…' : 'Tải thêm'}
          </button>
        )}
        <button
          type="button"
          className="btn-secondary"
          data-testid="missing-reload"
          disabled={pending}
          onClick={() => load(1)}
        >
          Tải lại
        </button>
      </div>
      <p className="text-xs text-[var(--text-secondary)]">
        Trạng thái tính theo giờ máy chủ lúc tải; giờ hiển thị theo Asia/Ho_Chi_Minh.
      </p>
      <CorrelationId value={view.correlationId} />
      {selected && (
        <MissingStatementHistorySheet
          token={token}
          target={selected}
          onExpired={onExpired}
          onClose={() => setSelected(null)}
          onReloadList={() => load(1)}
        />
      )}
    </div>
  );
}
