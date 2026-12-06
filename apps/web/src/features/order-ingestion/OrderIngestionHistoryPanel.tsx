'use client';

import React, { useEffect, useState } from 'react';
import type { OrderIngestionStoredRow } from '@shipde/contracts';
import { CorrelationId } from '@/components/notifications/StatePanels';
import {
  getOrderIngestion,
  type HistoryDetail,
  HistoryError,
  type HistoryFailure,
  type HistoryPage,
  listOrderIngestions,
} from './ingestion-history-api';
import { OrderView } from './OrderView';
import {
  CHANNEL_LABEL,
  HISTORY_FAILURE_TEXT,
  OUTCOME_LABEL,
  OUTCOME_TONE,
  ROW_CODE_LABEL,
  SOURCE_LABEL,
  TONE_CLASS,
} from './labels';

const DEFAULT_PAGE_SIZE = 20;

type ListState =
  | { kind: 'loading'; key: string }
  | { kind: 'ready'; key: string; data: HistoryPage }
  | { kind: 'error'; key: string; failure: HistoryFailure; correlationId: string | null };

type DetailState =
  | { kind: 'loading'; key: string }
  | { kind: 'ready'; key: string; data: HistoryDetail }
  | { kind: 'error'; key: string; failure: HistoryFailure; correlationId: string | null };

function formatTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString('vi-VN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

/**
 * FEAT-SRC-02 Slice B4 (D30): lists past order ingestion batches over listOrderIngestions and
 * opens one batch's stored row outcomes over getOrderIngestion, reusing OrderView for each
 * created or replayed row.
 */
export function OrderIngestionHistoryPanel({
  token,
  onSignedOut,
}: {
  token: string;
  onSignedOut: () => void;
}) {
  const [page, setPage] = useState(1);
  const [reloadTick, setReloadTick] = useState(0);
  const [selectedBatchId, setSelectedBatchId] = useState<string | null>(null);
  const requestKey = `${page}:${reloadTick}`;
  const [listState, setListState] = useState<ListState>({ kind: 'loading', key: requestKey });

  useEffect(() => {
    const controller = new AbortController();
    const currentKey = `${page}:${reloadTick}`;
    listOrderIngestions(token, page, DEFAULT_PAGE_SIZE, onSignedOut, controller.signal)
      .then((data) => {
        if (!controller.signal.aborted) {
          setListState({ kind: 'ready', key: currentKey, data });
        }
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        if (error instanceof HistoryError) {
          setListState({
            kind: 'error',
            key: currentKey,
            failure: error.kind,
            correlationId: error.correlationId,
          });
          return;
        }
        setListState({
          kind: 'error',
          key: currentKey,
          failure: 'unavailable',
          correlationId: null,
        });
      });
    return () => controller.abort();
  }, [token, page, reloadTick, onSignedOut]);

  const isLoading = listState.kind === 'loading' || listState.key !== requestKey;

  return (
    <section
      aria-label="Lịch sử lô đơn đã nhận"
      data-testid="ingest-history-panel"
      className="space-y-4"
    >
      <div className="modern-card space-y-4 p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-lg font-semibold">Lịch sử lô đơn đã nhận</h2>
            <p className="text-xs text-(--text-secondary)">
              Sắp xếp mới nhất trước. Mỗi lô giữ kết quả từng dòng mà không lưu nội dung thô chứa
              PII.
            </p>
          </div>
          <button
            type="button"
            className="btn-secondary text-xs"
            data-testid="ingest-history-refresh"
            disabled={isLoading}
            onClick={() => setReloadTick((t) => t + 1)}
          >
            Tải lại
          </button>
        </div>

        {isLoading && (
          <p role="status" data-testid="ingest-history-loading" className="text-sm">
            Đang tải lịch sử lô đơn...
          </p>
        )}

        {!isLoading && listState.kind === 'error' && (
          <div
            role="alert"
            data-testid={`ingest-history-error-${listState.failure}`}
            className="space-y-2 rounded border border-(--status-risk-border) bg-(--status-risk-bg) p-4 text-sm text-(--status-risk-text)"
          >
            <p className="font-semibold">{HISTORY_FAILURE_TEXT[listState.failure][0]}</p>
            <p>{HISTORY_FAILURE_TEXT[listState.failure][1]}</p>
            {listState.correlationId && <CorrelationId value={listState.correlationId} />}
            <div className="pt-1">
              <button
                type="button"
                className="btn-secondary text-xs"
                data-testid="ingest-history-retry"
                onClick={() => {
                  if (listState.failure === 'invalid' && page !== 1) {
                    setPage(1);
                  } else {
                    setReloadTick((t) => t + 1);
                  }
                }}
              >
                Thử lại
              </button>
            </div>
          </div>
        )}

        {!isLoading && listState.kind === 'ready' && (
          <div className="space-y-3">
            <CorrelationId value={listState.data.correlationId} />
            {listState.data.items.length === 0 ? (
              <p
                role="status"
                data-testid="ingest-history-empty"
                className="text-sm text-(--text-secondary)"
              >
                Chưa có lô đơn nào được ghi nhận trong phạm vi xem của bạn.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm" data-testid="ingest-history-table">
                  <caption className="sr-only">Danh sách các lô nhận đơn từ OMS/POS</caption>
                  <thead>
                    <tr className="border-b border-(--border-subtle) text-xs text-(--text-secondary)">
                      <th scope="col" className="py-2 pr-3">
                        Thời gian
                      </th>
                      <th scope="col" className="py-2 pr-3">
                        Nguồn / Kênh
                      </th>
                      <th scope="col" className="py-2 pr-3">
                        Kết quả
                      </th>
                      <th scope="col" className="py-2 pr-3">
                        Mã lô
                      </th>
                      <th scope="col" className="py-2">
                        Thao tác
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {listState.data.items.map((item) => {
                      const isSelected = selectedBatchId === item.batch_id;
                      return (
                        <tr
                          key={item.batch_id}
                          data-testid={`ingest-history-row-${item.batch_id}`}
                          className="border-t border-(--border-subtle) align-top"
                        >
                          <td className="py-2 pr-3 whitespace-nowrap">
                            {formatTimestamp(item.ingested_at)}
                          </td>
                          <td className="py-2 pr-3">
                            <span className="font-medium">{SOURCE_LABEL[item.source_system]}</span>{' '}
                            <span className="rounded border border-(--border-subtle) px-1.5 py-0.5 text-xs">
                              {CHANNEL_LABEL[item.channel]}
                            </span>
                          </td>
                          <td className="py-2 pr-3 text-xs">
                            <span>{item.row_count} dòng: </span>
                            <span className="font-medium">{item.created} mới</span>,{' '}
                            <span>{item.replayed} đã có</span>, <span>{item.rejected} từ chối</span>
                          </td>
                          <td className="py-2 pr-3 font-mono text-xs break-all">{item.batch_id}</td>
                          <td className="py-2">
                            <button
                              type="button"
                              className="btn-secondary text-xs"
                              aria-expanded={isSelected}
                              data-testid={`ingest-history-open-${item.batch_id}`}
                              onClick={() =>
                                setSelectedBatchId((prev) =>
                                  prev === item.batch_id ? null : item.batch_id
                                )
                              }
                            >
                              {isSelected ? 'Đóng chi tiết' : 'Xem chi tiết'}
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}

            <nav
              aria-label="Phân trang lịch sử nhận đơn"
              className="flex items-center justify-between pt-2 text-xs"
            >
              <span data-testid="ingest-history-page-info">Trang {listState.data.page}</span>
              <div className="flex gap-2">
                <button
                  type="button"
                  className="btn-secondary text-xs"
                  data-testid="ingest-history-prev"
                  disabled={listState.data.page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                >
                  Trang trước
                </button>
                <button
                  type="button"
                  className="btn-secondary text-xs"
                  data-testid="ingest-history-next"
                  disabled={!listState.data.hasMore}
                  onClick={() => setPage((p) => p + 1)}
                >
                  Trang sau
                </button>
              </div>
            </nav>
          </div>
        )}
      </div>

      {selectedBatchId && (
        <BatchDetailPanel
          key={selectedBatchId}
          batchId={selectedBatchId}
          token={token}
          onSignedOut={onSignedOut}
          onClose={() => setSelectedBatchId(null)}
        />
      )}
    </section>
  );
}

function BatchDetailPanel({
  batchId,
  token,
  onSignedOut,
  onClose,
}: {
  batchId: string;
  token: string;
  onSignedOut: () => void;
  onClose: () => void;
}) {
  const [reloadTick, setReloadTick] = useState(0);
  const requestKey = `${batchId}:${reloadTick}`;
  const [state, setState] = useState<DetailState>({ kind: 'loading', key: requestKey });

  useEffect(() => {
    const controller = new AbortController();
    const currentKey = `${batchId}:${reloadTick}`;
    getOrderIngestion(token, batchId, onSignedOut, controller.signal)
      .then((data) => {
        if (!controller.signal.aborted) {
          setState({ kind: 'ready', key: currentKey, data });
        }
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        if (error instanceof HistoryError) {
          setState({
            kind: 'error',
            key: currentKey,
            failure: error.kind,
            correlationId: error.correlationId,
          });
          return;
        }
        setState({
          kind: 'error',
          key: currentKey,
          failure: 'unavailable',
          correlationId: null,
        });
      });
    return () => controller.abort();
  }, [batchId, token, reloadTick, onSignedOut]);

  const isLoading = state.kind === 'loading' || state.key !== requestKey;

  return (
    <div
      data-testid="ingest-history-detail"
      className="modern-card space-y-3 p-5"
      aria-label="Chi tiết lô đơn"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-base font-semibold">Chi tiết lô đơn</h3>
        <button
          type="button"
          className="btn-secondary text-xs"
          data-testid="ingest-history-detail-close"
          onClick={onClose}
        >
          Đóng
        </button>
      </div>

      {isLoading && (
        <p role="status" data-testid="ingest-history-detail-loading" className="text-sm">
          Đang tải chi tiết lô đơn...
        </p>
      )}

      {!isLoading && state.kind === 'error' && (
        <div
          role="alert"
          data-testid={`ingest-history-detail-error-${state.failure}`}
          className="space-y-2 rounded border border-(--status-risk-border) bg-(--status-risk-bg) p-4 text-sm text-(--status-risk-text)"
        >
          <p className="font-semibold">{HISTORY_FAILURE_TEXT[state.failure][0]}</p>
          <p>{HISTORY_FAILURE_TEXT[state.failure][1]}</p>
          {state.correlationId && <CorrelationId value={state.correlationId} />}
          {state.failure !== 'not_found' && (
            <div className="pt-1">
              <button
                type="button"
                className="btn-secondary text-xs"
                data-testid="ingest-history-detail-retry"
                onClick={() => setReloadTick((t) => t + 1)}
              >
                Thử lại
              </button>
            </div>
          )}
        </div>
      )}

      {!isLoading && state.kind === 'ready' && (
        <div className="space-y-3">
          <p role="status" className="font-semibold">
            Lô {SOURCE_LABEL[state.data.batch.source_system]} (
            {CHANNEL_LABEL[state.data.batch.channel]}): {state.data.batch.created} đơn mới,{' '}
            {state.data.batch.replayed} đơn đã có từ trước, {state.data.batch.rejected} dòng bị từ
            chối.
          </p>
          <dl className="grid gap-2 text-xs sm:grid-cols-3">
            <div>
              <dt className="text-(--text-secondary)">Mã lô</dt>
              <dd className="font-mono break-all" data-testid="ingest-history-detail-batch-id">
                {state.data.batch.batch_id}
              </dd>
            </div>
            <div>
              <dt className="text-(--text-secondary)">Thời gian nhận</dt>
              <dd>{formatTimestamp(state.data.batch.ingested_at)}</dd>
            </div>
            <div>
              <dt className="text-(--text-secondary)">Người gửi</dt>
              <dd className="font-mono break-all">{state.data.batch.ingested_by}</dd>
            </div>
          </dl>
          <CorrelationId value={state.data.correlationId} />

          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm" data-testid="ingest-history-detail-rows">
              <caption className="sr-only">Kết quả từng dòng của lô đơn</caption>
              <thead>
                <tr className="border-b border-(--border-subtle) text-xs text-(--text-secondary)">
                  <th scope="col" className="py-2 pr-3">
                    Dòng
                  </th>
                  <th scope="col" className="py-2 pr-3">
                    Mã đơn nguồn
                  </th>
                  <th scope="col" className="py-2 pr-3">
                    Kết quả
                  </th>
                  <th scope="col" className="py-2">
                    Chi tiết
                  </th>
                </tr>
              </thead>
              <tbody>
                {state.data.batch.rows.map((row) => (
                  <StoredRow key={row.row_no} row={row} token={token} onExpired={onSignedOut} />
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

function StoredRow({
  row,
  token,
  onExpired,
}: {
  row: OrderIngestionStoredRow;
  token: string;
  onExpired: () => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <tr
      data-testid={`ingest-history-detail-row-${row.row_no}`}
      className="border-t border-(--border-subtle) align-top"
    >
      <td className="py-2 pr-3">{row.row_no}</td>
      <td className="py-2 pr-3 font-mono break-all">{row.external_order_id ?? '—'}</td>
      <td className="py-2 pr-3">
        <span
          className={`rounded border px-2 py-0.5 text-xs ${TONE_CLASS[OUTCOME_TONE[row.outcome]]}`}
        >
          {OUTCOME_LABEL[row.outcome]}
        </span>
      </td>
      <td className="py-2">
        {row.order_id && (
          <div className="space-y-1">
            <p className="text-xs">
              Mã đơn Ship Dễ: <code className="font-mono break-all">{row.order_id}</code>
            </p>
            <button
              type="button"
              className="btn-secondary text-xs"
              aria-expanded={open}
              data-testid={`ingest-history-detail-open-order-${row.row_no}`}
              onClick={() => setOpen((v) => !v)}
            >
              {open ? 'Ẩn đơn' : 'Xem đơn'}
            </button>
            {open && <OrderView token={token} orderId={row.order_id} onExpired={onExpired} />}
          </div>
        )}
        {row.error && (
          <div className="space-y-1">
            <p>
              {ROW_CODE_LABEL[row.error.code] ?? row.error.code} ({row.error.status})
            </p>
            {row.error.fields.length > 0 && (
              <ul className="list-disc pl-5 text-xs">
                {row.error.fields.map((f) => (
                  <li key={`${f.field}:${f.code}`}>
                    <code>{f.field}</code>: {f.code}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </td>
    </tr>
  );
}
