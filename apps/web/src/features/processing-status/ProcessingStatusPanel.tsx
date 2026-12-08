'use client';

import type { StatementWaybillProcessingStatus } from '@shipde/contracts';
import Link from 'next/link';
import React, { useCallback, useState } from 'react';
import {
  CorrelationId,
  ErrorPanel,
  ForbiddenPanel,
  LoadingPanel,
} from '@/components/notifications/StatePanels';
import { RISK, WARN } from '../shipment-drafts/DraftOutcome';
import { PROCESSING_STATUSES, type ProcessingStatus, type StatusError } from './api';
import {
  BLOCKED_NOTICE,
  FAILURE_TEXT,
  SCOPE_HIDDEN,
  SOURCE_ONLY_NOTICE,
  STATUS_TEXT,
} from './labels';
import { type StatusView, useStatusList } from './useStatusList';

const TH = 'px-3 py-2 text-left font-medium';
const TD = 'align-top sm:px-3 sm:py-2';
const MOBILE_LABEL = 'block font-sans text-xs font-normal text-(--text-secondary) sm:hidden';

/** SCR-IMPORT-01 processing statuses of one statement (FEAT-MAT-04 Slice B1, D12–D16). */
export function ProcessingStatusPanel(props: {
  importId: string;
  token: string;
  onExpired: () => void;
}) {
  const { importId, token, onExpired } = props;
  const [status, setStatus] = useState<ProcessingStatus | null>(null);
  return (
    <div className="space-y-4">
      <label className="block max-w-xs space-y-1 text-sm font-semibold">
        <span>Trạng thái vận đơn</span>
        <select
          className="block w-full rounded-lg border border-(--border-subtle) bg-(--bg-card) px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-(--border-focus)"
          value={status ?? ''}
          onChange={(event) => {
            const value = event.currentTarget.value;
            setStatus(PROCESSING_STATUSES.find((candidate) => candidate === value) ?? null);
          }}
        >
          <option value="">Tất cả trạng thái</option>
          {PROCESSING_STATUSES.map((value) => (
            <option key={value} value={value}>
              {STATUS_TEXT[value].label}
            </option>
          ))}
        </select>
      </label>
      <StatusResults
        key={`${importId}:${status ?? ''}`}
        importId={importId}
        token={token}
        onExpired={onExpired}
        status={status}
      />
    </div>
  );
}

function StatusResults({
  importId,
  token,
  onExpired,
  status,
}: {
  importId: string;
  token: string;
  onExpired: () => void;
  status: ProcessingStatus | null;
}) {
  const onStatus = useCallback((code: number) => code === 401 && onExpired(), [onExpired]);
  const { view, reload, loadMore } = useStatusList(importId, token, onStatus, status);
  return (
    <StatusBody
      importId={importId}
      view={view}
      onRetry={reload}
      onMore={loadMore}
      status={status}
    />
  );
}

/** Every state of the screen, from the view alone (D15). */
export function StatusBody(props: {
  importId: string;
  view: StatusView;
  onRetry: () => void;
  onMore: () => void;
  status?: ProcessingStatus | null;
}) {
  const { importId, view, onRetry, onMore, status } = props;
  if (view.phase === 'loading') return <LoadingPanel label="Đang tải trạng thái xử lý…" />;
  if (view.phase === 'failed')
    return <Failure importId={importId} error={view.error} onRetry={onRetry} />;
  const more = view.more;
  return (
    <section aria-labelledby="status-heading" className="space-y-3" data-testid="status-list">
      <h2 id="status-heading" className="text-lg font-semibold">
        Trạng thái xử lý theo vận đơn
      </h2>
      {view.importStatus === 'BLOCKED' ? (
        <p role="status" className={WARN} data-testid="status-blocked">
          {BLOCKED_NOTICE}
        </p>
      ) : (
        <p className="text-sm text-(--text-secondary)">{SOURCE_ONLY_NOTICE}</p>
      )}
      <CorrelationId value={view.correlationId} />
      {view.items.length === 0 ? (
        <p className="modern-card p-5 text-sm" data-testid="status-empty">
          {status
            ? 'Không có vận đơn nào ở trạng thái đã chọn.'
            : 'Bảng kê này không có dòng nào mang mã vận đơn.'}
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table role="table" className="w-full text-sm max-sm:block">
            <caption className="sr-only">
              Một trạng thái xử lý cho mỗi mã vận đơn của bảng kê
            </caption>
            <thead role="rowgroup" className="max-sm:sr-only">
              <tr role="row">
                <th role="columnheader" scope="col" className={TH}>
                  Mã vận đơn
                </th>
                <th role="columnheader" scope="col" className={TH}>
                  Trạng thái xử lý
                </th>
                <th role="columnheader" scope="col" className={TH}>
                  Dòng đầu
                </th>
                <th role="columnheader" scope="col" className={TH}>
                  Số dòng
                </th>
                <th role="columnheader" scope="col" className={TH}>
                  Vận đơn Ship Dễ
                </th>
              </tr>
            </thead>
            <tbody role="rowgroup" className="max-sm:block">
              {view.items.map((item) => (
                <Row key={item.normalized_waybill} item={item} />
              ))}
            </tbody>
          </table>
        </div>
      )}
      {more !== 'idle' && more !== 'loading' && (
        <div role="alert" className={RISK} data-testid={`status-more-error-${more.kind}`}>
          <p>{FAILURE_TEXT[more.kind]}</p>
          <CorrelationId value={more.correlationId} />
        </div>
      )}
      {view.nextCursor && (
        <button
          type="button"
          className="btn-secondary"
          disabled={more === 'loading'}
          aria-busy={more === 'loading'}
          onClick={onMore}
          data-testid="status-more"
        >
          {more === 'loading' ? 'Đang tải…' : 'Tải thêm'}
        </button>
      )}
    </section>
  );
}

function Row({ item }: { item: StatementWaybillProcessingStatus }) {
  const text = STATUS_TEXT[item.status];
  const shipment = item.matched_shipment;
  return (
    <tr
      role="row"
      className="border-t border-(--border-subtle) max-sm:grid max-sm:grid-cols-2 max-sm:gap-x-4 max-sm:gap-y-2 max-sm:py-3"
      data-testid={`status-row-${item.first_row_number}`}
    >
      <th
        role="rowheader"
        scope="row"
        className={`${TD} font-mono font-normal break-all max-sm:col-span-2 max-sm:text-left`}
      >
        <span aria-hidden="true" className={MOBILE_LABEL}>
          Mã vận đơn
        </span>
        <span>{item.normalized_waybill}</span>
      </th>
      <td role="cell" className={`${TD} max-sm:col-span-2`}>
        <span className="font-medium" data-testid="status-label">
          {text.label}
        </span>
        <p className="text-xs text-(--text-secondary)">{text.hint}</p>
      </td>
      <td role="cell" className={TD}>
        <span aria-hidden="true" className={MOBILE_LABEL}>
          Dòng đầu
        </span>
        {item.first_row_number}
      </td>
      <td role="cell" className={TD}>
        <span aria-hidden="true" className={MOBILE_LABEL}>
          Số dòng
        </span>
        {item.line_count}
      </td>
      <td role="cell" className={`${TD} max-sm:col-span-2`}>
        <span aria-hidden="true" className={MOBILE_LABEL}>
          Vận đơn Ship Dễ
        </span>
        {shipment === null ? (
          '—'
        ) : shipment.id ? (
          <span className="font-mono break-all">{shipment.id}</span>
        ) : (
          <span data-testid="status-scope-hidden">{SCOPE_HIDDEN}</span>
        )}
      </td>
    </tr>
  );
}

function Failure(props: { importId: string; error: StatusError; onRetry: () => void }) {
  const { importId, error, onRetry } = props;
  const { kind, correlationId } = error;
  if (kind === 'forbidden')
    return (
      <ForbiddenPanel
        message={FAILURE_TEXT.forbidden}
        correlationId={correlationId}
        links={[{ href: '/', label: 'Về trang tổng quan' }]}
      />
    );
  if (kind === 'unknown')
    return (
      <ErrorPanel
        title="Chưa tải được trạng thái xử lý"
        error={{ message: FAILURE_TEXT.unknown, correlationId }}
        onRetry={onRetry}
      />
    );
  return (
    <div role="alert" className={`${WARN} space-y-2`} data-testid={`status-error-${kind}`}>
      <p>{FAILURE_TEXT[kind]}</p>
      <CorrelationId value={correlationId} />
      {kind === 'not_matched' && (
        <Link
          className="btn-secondary"
          href={`/reconciliation/imports/${encodeURIComponent(importId)}/waybill-matches`}
          data-testid="status-run-match"
        >
          Mở trang ghép vận đơn
        </Link>
      )}
    </div>
  );
}
