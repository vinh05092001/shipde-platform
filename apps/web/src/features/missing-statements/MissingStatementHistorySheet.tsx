'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { MissingStatementHistoryEntry, MissingStatementItem } from '@shipde/contracts';
import { CorrelationId, LoadingPanel } from '@/components/notifications/StatePanels';
import { Sheet } from '@/components/ui/sheet';
import { formatDateTime } from '../shipment-drafts/date-time';
import { fetchMissingStatementHistory, ListError, type HistoryPage, type ListFailure } from './api';
import { REASON_TEXT, STATE_TEXT } from './labels';

type Loaded = HistoryPage & { kind: 'loaded'; more: 'idle' | 'pending' | ListError };
type View = { kind: 'loading' } | { kind: 'failed'; error: ListError } | Loaded;
type Target = Pick<MissingStatementItem, 'shipment_id' | 'tracking_code'>;

const TITLE = 'Lịch sử đánh giá vận đơn';
const CAUSE_TEXT: Record<MissingStatementHistoryEntry['causes'][number], string> = {
  INITIAL: 'Đánh giá lần đầu',
  TIME: 'Đến mốc thời gian',
  DATA: 'Dữ liệu thay đổi',
  POLICY: 'Chính sách thay đổi',
};
const ERROR_TEXT: Record<ListFailure, string> = {
  expired: 'Phiên đăng nhập đã hết hiệu lực. Tải lại trang để dùng phiên hiện tại.',
  forbidden:
    'Bạn không có quyền xem lịch sử vận đơn. Liên hệ quản trị viên cửa hàng để kiểm tra quyền.',
  unavailable: 'Vận đơn hiện không khả dụng. Đóng lịch sử và tải lại danh sách vận đơn.',
  busy: 'Máy chủ đang bận. Thử tải lại sau giây lát.',
  unknown: 'Chưa đọc được lịch sử của vận đơn này. Thử tải lại.',
};

function outcomeBadge(outcome: MissingStatementHistoryEntry['outcome']): string {
  if (outcome === 'STATEMENT_RECEIVED') return 'badge-ok';
  if (outcome === 'OVERDUE_MISSING_COD_SUSPECTED') return 'badge-risk';
  if (outcome === 'DATA_INCOMPLETE') return 'badge-warn';
  return 'badge-info';
}

function outcomeLabel(outcome: MissingStatementHistoryEntry['outcome']): string {
  if (outcome === 'STATEMENT_RECEIVED') return 'Đã nhận bảng kê';
  if (outcome === 'SHIPMENT_NOT_DELIVERED') return 'Vận đơn rời trạng thái Đã giao';
  return STATE_TEXT[outcome].label;
}

function Moment({ at }: { at: string | null }) {
  if (at === null) return <span>Chưa có</span>;
  return (
    <time dateTime={at} className="tabular-nums">
      {formatDateTime(at)}
    </time>
  );
}

function Evaluation({ item }: { item: MissingStatementHistoryEntry }) {
  return (
    <li className="space-y-2 py-3 text-sm" data-testid="history-entry" data-seq={item.sequence}>
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className={outcomeBadge(item.outcome)}>{outcomeLabel(item.outcome)}</span>
          <span className="font-mono text-xs text-(--text-secondary)">#{item.sequence}</span>
        </div>
        <div className="text-xs text-(--text-secondary)">
          <Moment at={item.evaluated_at} />
        </div>
      </div>
      <p className="text-xs text-(--text-secondary)">
        Nguyên nhân: {item.causes.map((cause) => CAUSE_TEXT[cause]).join(' · ')}
      </p>
      {item.reason_code && <p className="text-sm">{REASON_TEXT[item.reason_code]}</p>}
      {item.milestone_a !== null && (
        <dl className="grid grid-cols-1 gap-2 rounded-lg border border-(--border-subtle) bg-(--bg-subtle) p-2.5 sm:grid-cols-3">
          <div>
            <dt className="text-xs text-(--text-secondary)">Đủ điều kiện (A)</dt>
            <dd className="text-xs font-medium">
              <Moment at={item.milestone_a} />
            </dd>
          </div>
          <div>
            <dt className="text-xs text-(--text-secondary)">Chốt kỳ (B)</dt>
            <dd className="text-xs font-medium">
              <Moment at={item.milestone_b} />
            </dd>
          </div>
          <div>
            <dt className="text-xs text-(--text-secondary)">Hạn chuyển tiền (C)</dt>
            <dd className="text-xs font-medium">
              <Moment at={item.milestone_c} />
            </dd>
          </div>
        </dl>
      )}
      <dl className="grid grid-cols-1 gap-x-4 gap-y-1 text-xs sm:grid-cols-2">
        <div>
          <dt className="inline text-(--text-secondary)">Giao lúc: </dt>
          <dd className="inline font-medium">
            <Moment at={item.delivered_at} />
          </dd>
        </div>
        <div>
          <dt className="inline text-(--text-secondary)">Bảng kê: </dt>
          <dd className="inline font-medium">
            {item.has_statement_line ? 'Đã có dòng bảng kê' : 'Chưa có dòng bảng kê'}
          </dd>
        </div>
        {item.valid_exclusion && (
          <div>
            <dt className="inline text-(--text-secondary)">Loại trừ hợp lệ: </dt>
            <dd className="inline font-medium">Có</dd>
          </div>
        )}
        <div className="sm:col-span-2">
          <dt className="inline text-(--text-secondary)">Phiên bản chính sách: </dt>
          <dd className="inline font-mono break-all">{item.policy_version_id ?? 'Chưa có'}</dd>
        </div>
      </dl>
    </li>
  );
}

function HistoryFailure({
  error,
  retry,
  reloadList,
  older = false,
}: {
  error: ListError;
  retry?: () => void;
  reloadList?: () => void;
  older?: boolean;
}) {
  return (
    <div
      role="alert"
      data-testid={`history-error-${error.kind}`}
      className="space-y-2 rounded-lg border border-(--status-risk-border) bg-(--status-risk-bg) p-3 text-sm"
    >
      {error.kind === 'forbidden' && <h3 className="font-semibold">Quyền truy cập (403)</h3>}
      <p>
        {older
          ? 'Chưa tải được các đánh giá cũ hơn. Lịch sử đang hiển thị được giữ nguyên.'
          : ERROR_TEXT[error.kind]}
      </p>
      <CorrelationId value={error.correlationId} />
      {retry && (
        <button type="button" className="btn-secondary" onClick={retry}>
          {older ? 'Thử tải đánh giá cũ hơn' : 'Tải lại lịch sử'}
        </button>
      )}
      {!older && error.kind === 'unavailable' && reloadList && (
        <button type="button" className="btn-secondary" onClick={reloadList}>
          Đóng và tải lại danh sách
        </button>
      )}
    </div>
  );
}

function HistoryContents({
  token,
  target,
  onExpired,
  onReloadList,
}: {
  token: string;
  target: Target;
  onExpired: () => void;
  onReloadList?: () => void;
}) {
  const [view, setView] = useState<View>({ kind: 'loading' });
  const inFlight = useRef<AbortController | null>(null);

  const request = useCallback(
    (before: number | null) => {
      if (inFlight.current) return;
      const controller = new AbortController();
      inFlight.current = controller;

      fetchMissingStatementHistory(
        token,
        target.shipment_id,
        before,
        (status) => {
          if (controller.signal.aborted) return;
          if (status === 401) onExpired();
          // Clear previous pages on the status line, before trying to parse a potentially slow body.
          if (status === 401 || status === 403 || status === 404) {
            const kind = status === 401 ? 'expired' : status === 403 ? 'forbidden' : 'unavailable';
            setView({ kind: 'failed', error: new ListError(kind, null) });
          }
        },
        controller.signal
      )
        .then(
          (page) => {
            if (controller.signal.aborted) return;
            setView((prior) => ({
              ...page,
              kind: 'loaded',
              items:
                before !== null && prior.kind === 'loaded'
                  ? [...prior.items, ...page.items]
                  : page.items,
              more: 'idle',
            }));
          },
          (caught: unknown) => {
            if (controller.signal.aborted) return;
            const error = caught instanceof ListError ? caught : new ListError('unknown', null);
            const retryable = error.kind === 'busy' || error.kind === 'unknown';
            setView((prior) =>
              before !== null && retryable && prior.kind === 'loaded'
                ? { ...prior, more: error }
                : { kind: 'failed', error }
            );
          }
        )
        .finally(() => {
          if (inFlight.current === controller) inFlight.current = null;
        });
    },
    [token, target.shipment_id, onExpired]
  );

  /** User-triggered reads update pending state before starting; mount starts from 'loading'. */
  const load = useCallback(
    (before: number | null) => {
      if (inFlight.current) return;
      if (before === null) setView({ kind: 'loading' });
      else setView((prior) => (prior.kind === 'loaded' ? { ...prior, more: 'pending' } : prior));
      request(before);
    },
    [request]
  );

  useEffect(() => {
    request(null);
    return () => {
      inFlight.current?.abort();
      inFlight.current = null;
    };
  }, [request]);

  if (view.kind === 'loading') return <LoadingPanel label="Đang tải lịch sử đánh giá vận đơn…" />;
  if (view.kind === 'failed') {
    const retryable = view.error.kind === 'busy' || view.error.kind === 'unknown';
    return (
      <HistoryFailure
        error={view.error}
        retry={retryable ? () => load(null) : undefined}
        reloadList={onReloadList}
      />
    );
  }
  const hasOlder = view.nextBefore !== null;
  const canLoadOlder = hasOlder && !(view.more instanceof ListError);
  const pending = view.more === 'pending';
  return (
    <>
      {view.items.length > 0 ? (
        <ol
          role="list"
          aria-label="Các lần đánh giá, mới nhất trước"
          className="list-none divide-y divide-(--border-subtle)"
        >
          {view.items.map((entry) => (
            <Evaluation key={entry.sequence} item={entry} />
          ))}
        </ol>
      ) : (
        <p className="py-2 text-sm text-(--text-secondary)" data-testid="history-empty">
          Chưa có lần đánh giá nào được ghi cho vận đơn này.
        </p>
      )}
      {view.more instanceof ListError && (
        <HistoryFailure error={view.more} older retry={() => load(view.nextBefore)} />
      )}
      {canLoadOlder && (
        <button
          type="button"
          className="btn-secondary"
          data-testid="history-load-older"
          disabled={pending}
          aria-busy={pending}
          onClick={() => load(view.nextBefore)}
        >
          {pending ? 'Đang tải đánh giá cũ hơn…' : 'Tải đánh giá cũ hơn'}
        </button>
      )}
      <p className="text-xs text-(--text-secondary)">
        Mốc thời gian hiển thị theo Asia/Ho_Chi_Minh; các bản ghi chỉ thêm mới, không bị ghi đè.
      </p>
      <CorrelationId value={view.correlationId} />
    </>
  );
}

export function MissingStatementHistorySheet({
  token,
  target,
  onExpired,
  onClose,
  onReloadList,
}: {
  token: string;
  target: Target;
  onExpired: () => void;
  onClose: () => void;
  onReloadList?: () => void;
}) {
  return (
    <Sheet
      open
      title={TITLE}
      variant="command"
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <div
        role="region"
        aria-label="Nội dung lịch sử đánh giá"
        tabIndex={0}
        className="shell-command-results"
        data-testid="history-sheet-body"
      >
        <div className="space-y-3 p-2">
          <header className="border-b border-(--border-subtle) pb-3">
            <p className="text-xs text-(--text-secondary)">Mã vận đơn</p>
            <p className="font-mono font-semibold break-all">{target.tracking_code}</p>
          </header>
          <HistoryContents
            key={`${token}:${target.shipment_id}`}
            token={token}
            target={target}
            onExpired={onExpired}
            onReloadList={onReloadList}
          />
        </div>
      </div>
    </Sheet>
  );
}
