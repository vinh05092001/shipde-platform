'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { CircleAlert, RotateCw } from 'lucide-react';
import type { MissingStatementItem } from '@shipde/contracts';
import { CorrelationId, LoadingPanel } from '@/components/notifications/StatePanels';
import { EmptyState } from '@/components/ui/EmptyState';
import { FilterBar } from '@/components/ui/FilterBar';
import { SectionCard } from '@/components/ui/SectionCard';
import {
  fetchMissingStatements,
  ListError,
  type ListPage,
  MISSING_STATES,
  type MissingState,
} from './api';
import { mergeRows, summarize } from './counts';
import { FAILURE_TEXT, STATE_TEXT } from './labels';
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

function Failure({
  error,
  onRetry,
  inline,
}: {
  error: ListError;
  onRetry: () => void;
  inline?: boolean;
}) {
  const expired = error.kind === 'expired';
  const forbidden = error.kind === 'forbidden';
  return (
    <EmptyState
      variant={inline ? 'plain' : 'card'}
      kind={forbidden ? 'forbidden' : 'error'}
      title={expired ? 'Phiên đăng nhập đã thay đổi' : undefined}
      testId={forbidden ? 'state-forbidden' : `missing-error-${error.kind}`}
      description={FAILURE_TEXT[error.kind]}
      details={error.correlationId && <CorrelationId value={error.correlationId} />}
      action={
        forbidden && !inline ? (
          <Link href="/" className="btn-secondary">
            Về trang tổng quan
          </Link>
        ) : (
          <button
            type="button"
            className="btn-secondary"
            onClick={expired ? () => window.location.reload() : onRetry}
          >
            {expired ? 'Tải lại trang' : 'Thử lại'}
          </button>
        )
      }
    />
  );
}

/** SCR-AUD-01 six missing states (FEAT-MIS-01 Slice B, D14–D18). Read-only. */
export function MissingStatementsPanel(props: { token: string; onExpired: () => void }) {
  const { token, onExpired } = props;
  const [view, setView] = useState<View>({ kind: 'loading' });
  const [selected, setSelected] = useState<MissingStatementItem | null>(null);
  const [status, setStatus] = useState<MissingState | ''>('');
  const [search, setSearch] = useState('');
  const clear = () => {
    setStatus('');
    setSearch('');
  };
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
  if (view.kind === 'failed') return <Failure error={view.error} onRetry={() => load(1)} />;

  const summary = summarize(view.rows, view.hasMore);
  const overdue = summary.counts.OVERDUE_MISSING_COD_SUSPECTED;
  const pending = view.more === 'pending';
  const term = search.trim().toLocaleLowerCase('vi');
  const rows = view.rows.filter(
    (row) =>
      (!status || row.state === status) && row.tracking_code.toLocaleLowerCase('vi').includes(term)
  );
  const filtered = Boolean(status || search);
  return (
    <div className="space-y-4" data-testid="missing-loaded-view">
      {overdue > 0 && (
        <p
          role="alert"
          className="flex items-center gap-2 rounded-lg border border-(--status-risk-border) bg-(--status-risk-bg) px-4 py-3 text-sm text-(--status-risk-text)"
          data-testid="missing-overdue-alert"
        >
          <CircleAlert aria-hidden="true" size={18} className="shrink-0" />
          {overdue} vận đơn đã quá hạn chuyển COD. Hãy kiểm tra với hãng vận chuyển.
        </p>
      )}
      <StateCards summary={summary} status={status} onStatus={setStatus} />
      <SectionCard
        title="Danh sách vận đơn"
        description="Trạng thái được tính tại lúc tải. Các mốc thời gian hiển thị theo giờ Việt Nam."
        flush
        actions={
          <button
            type="button"
            className="btn-secondary"
            data-testid="missing-reload"
            disabled={pending}
            onClick={() => load(1)}
          >
            <RotateCw aria-hidden="true" size={16} /> Tải lại
          </button>
        }
      >
        {(view.rows.length > 0 || filtered) && (
          <FilterBar
            className="section-card-body"
            idPrefix="missing-filter"
            label="Lọc vận đơn đã tải"
            fields={[
              {
                id: 'status',
                label: 'Trạng thái',
                kind: 'segments',
                value: status,
                options: [
                  { value: '', label: 'Tất cả', count: summary.loaded },
                  ...MISSING_STATES.map((value) => ({
                    value,
                    label: STATE_TEXT[value].label,
                    count: summary.counts[value],
                  })),
                ],
              },
              {
                id: 'search',
                label: 'Tìm mã vận đơn',
                kind: 'search',
                value: search,
                enterOnly: true,
                mono: true,
                placeholder: 'Nhập mã vận đơn đã tải',
              },
            ]}
            onChange={(id, value) =>
              id === 'search' ? setSearch(value) : setStatus(value as MissingState | '')
            }
            onClear={clear}
          />
        )}
        {rows.length > 0 ? (
          <MissingStatementsTable rows={rows} onHistory={setSelected} />
        ) : filtered ? (
          <EmptyState
            variant="plain"
            kind="filtered"
            testId="missing-filtered"
            description="Không có vận đơn đã tải nào khớp với bộ lọc hiện tại."
            action={
              <button type="button" className="btn-secondary" onClick={clear}>
                Xóa lọc
              </button>
            }
          />
        ) : (
          <EmptyState
            variant="plain"
            kind={view.hasMore ? 'first-use' : 'all-clear'}
            testId="missing-empty"
            title={view.hasMore ? 'Trang này chưa có vận đơn' : 'Không có vận đơn thiếu bảng kê'}
            description={
              view.hasMore
                ? 'Tải thêm để xem trang tiếp theo.'
                : 'Không còn vận đơn đã giao nào mà hãng chưa báo trên bảng kê đã khớp.'
            }
          />
        )}
        {view.more instanceof ListError && (
          <Failure inline error={view.more} onRetry={() => load(view.page + 1)} />
        )}
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
          <CorrelationId disclosure value={view.correlationId} />
          {view.hasMore && !(view.more instanceof ListError) && (
            <button
              type="button"
              className="btn-secondary"
              data-testid="missing-more"
              disabled={pending}
              aria-busy={pending}
              onClick={() => load(view.page + 1)}
            >
              {pending ? 'Đang tải thêm…' : 'Tải thêm'}
            </button>
          )}
        </div>
      </SectionCard>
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
