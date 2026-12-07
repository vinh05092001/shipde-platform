'use client';

import type { PickupRequest } from '@shipde/contracts';
import Link from 'next/link';
import React from 'react';
import {
  CorrelationId,
  ErrorPanel,
  ForbiddenPanel,
  LoadingPanel,
} from '@/components/notifications/StatePanels';
import { formatVietnamTime } from '../tracking/timestamp';
import { CARRIER_LABEL, SHIFT_LABEL, TONE_CLASS } from '../pickup-handover/labels';
import { CancelPickupDialog } from './CancelPickupDialog';
import { LIST_FAILURE_TEXT, STATUS_LABEL, STATUS_TONE } from './list-labels';
import type { PickupListError, PickupStatus } from './pickup-list-api';
import { type CancelState, useCancelPickup } from './useCancelPickup';
import { usePickupList } from './usePickupList';

const LOAD_FAILED = 'Không tải được danh sách yêu cầu lấy hàng. Bấm Thử lại.';

/**
 * FEAT-PUP-01 Slice B1 (D13–D15): one date's pickup requests over listPickupRequests, with cancel
 * over cancelPickupRequest. Mount with a fresh key for the current filters.
 */
export function PickupListPanel(props: {
  date: string;
  status: PickupStatus | null;
  warehouseId: string | null;
  token: string;
  onSignedOut: () => void;
}) {
  const { date, status, warehouseId, token, onSignedOut } = props;
  const { view, reload, loadMore, replace } = usePickupList(
    date,
    status,
    warehouseId,
    token,
    onSignedOut
  );
  const cancel = useCancelPickup(token, onSignedOut, replace);
  if (view.phase === 'loading') return <LoadingPanel label="Đang tải yêu cầu lấy hàng…" />;
  if (view.phase === 'failed') {
    const { kind, correlationId } = view.error;
    if (kind === 'forbidden')
      return (
        <ForbiddenPanel
          message={LIST_FAILURE_TEXT.forbidden[1]}
          correlationId={correlationId}
          links={[{ href: '/', label: 'Về trang chủ' }]}
          onRetry={reload}
        />
      );
    if (kind === 'expired') return <Notice error={view.error} />;
    const title = kind === 'invalid' ? LIST_FAILURE_TEXT.invalid[0] : 'Chưa tải được danh sách';
    return (
      <ErrorPanel title={title} error={{ message: LOAD_FAILED, correlationId }} onRetry={reload} />
    );
  }
  const pending = cancel.state;
  const target = pending && view.items.find((i) => i.id === pending.id);
  return (
    <section
      aria-label="Yêu cầu lấy hàng trong ngày"
      className="space-y-3"
      data-testid="pickup-list"
    >
      <CorrelationId value={view.correlationId} />
      {view.items.length === 0 ? (
        <p className="modern-card p-5 text-sm" data-testid="pickup-list-empty">
          Chưa có yêu cầu lấy hàng nào cho ngày {date} trong phạm vi bạn được xem.
        </p>
      ) : (
        <ul className="space-y-2">
          {view.items.map((item) => (
            <Row
              key={item.id}
              item={item}
              cancel={pending?.id === item.id ? pending : null}
              onAsk={() => cancel.ask(item.id)}
              onRetry={() => cancel.send(item.id)}
              onReload={reload}
            />
          ))}
        </ul>
      )}
      {view.more !== 'idle' && view.more !== 'loading' && <Notice error={view.more} />}
      {view.nextCursor && (
        <button
          type="button"
          className="btn-secondary"
          disabled={view.more === 'loading'}
          onClick={loadMore}
          data-testid="pickup-list-more"
        >
          {view.more === 'loading' ? 'Đang tải…' : 'Tải thêm'}
        </button>
      )}
      {pending?.phase === 'confirm' && target && (
        <CancelPickupDialog
          request={target}
          onConfirm={() => cancel.send(target.id)}
          onClose={cancel.dismiss}
        />
      )}
    </section>
  );
}

function Row(props: {
  item: PickupRequest;
  cancel: CancelState | null;
  onAsk: () => void;
  onRetry: () => void;
  onReload: () => void;
}) {
  const { item, cancel, onAsk, onRetry, onReload } = props;
  const sending = cancel?.phase === 'sending';
  const failed = cancel?.phase === 'failed' ? cancel.error : null;
  return (
    <li className="modern-card space-y-2 p-4 text-sm" data-testid="pickup-row">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-medium text-(--text-primary)">
          {CARRIER_LABEL[item.carrier_code]} · {SHIFT_LABEL[item.shift]}
        </p>
        <span
          data-testid="pickup-status"
          className={`rounded-full border px-2 py-0.5 text-xs ${TONE_CLASS[STATUS_TONE[item.status]]}`}
        >
          {STATUS_LABEL[item.status]}
        </span>
      </div>
      <p className="text-(--text-secondary)">
        Từ {formatVietnamTime(item.window_start)} đến {formatVietnamTime(item.window_end)} ·{' '}
        {item.shipment_ids.length} kiện
      </p>
      {failed && <Notice error={failed} />}
      <div className="flex flex-wrap gap-2">
        <Link className="btn-secondary" href={`/pickups/${encodeURIComponent(item.id)}/handover`}>
          Bàn giao
        </Link>
        {item.status === 'REQUESTED' &&
          (failed?.kind === 'unavailable' ? (
            <button
              type="button"
              className="btn-secondary"
              onClick={onRetry}
              data-testid="pickup-cancel-retry"
            >
              Thử lại
            </button>
          ) : (
            <button
              type="button"
              className="btn-secondary"
              disabled={sending}
              onClick={onAsk}
              data-testid="pickup-cancel"
            >
              {sending ? 'Đang hủy…' : 'Hủy yêu cầu'}
            </button>
          ))}
        {(failed?.kind === 'cancel_not_allowed' || failed?.kind === 'not_found') && (
          <button
            type="button"
            className="btn-secondary"
            onClick={onReload}
            data-testid="pickup-list-reload"
          >
            Tải lại danh sách
          </button>
        )}
      </div>
    </li>
  );
}

/** A fixed title and next step; a 401 shows no lookup code (D15). */
function Notice({ error }: { error: PickupListError }) {
  const [title, detail] = LIST_FAILURE_TEXT[error.kind];
  return (
    <div
      role="alert"
      data-testid={`pickup-${error.kind.replace(/_/g, '-')}`}
      className={`space-y-1 rounded-lg border p-3 text-sm ${TONE_CLASS[error.kind === 'unavailable' ? 'risk' : 'warn']}`}
    >
      <p className="font-semibold">{title}</p>
      <p>{detail}</p>
      {error.kind !== 'expired' && <CorrelationId value={error.correlationId} />}
    </div>
  );
}
