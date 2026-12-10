'use client';

import type { PickupRequest } from '@shipde/contracts';
import { Handshake, PackageCheck, Truck, X } from 'lucide-react';
import Link from 'next/link';
import React from 'react';
import { CorrelationId, LoadingPanel } from '@/components/notifications/StatePanels';
import { EmptyState } from '@/components/ui/EmptyState';
import { SectionCard } from '@/components/ui/SectionCard';
import { StatCard } from '@/components/ui/StatCard';
import { StatusBadge } from '@/components/ui/StatusBadge';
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
    if (kind === 'expired') return <Notice error={view.error} />;
    const forbidden = kind === 'forbidden';
    const title = forbidden
      ? 'Bạn không có quyền xem nội dung này (403)'
      : kind === 'invalid'
        ? LIST_FAILURE_TEXT.invalid[0]
        : 'Chưa tải được danh sách';
    return (
      <SectionCard ariaLabel="Danh sách yêu cầu lấy hàng">
        <div
          role={forbidden ? 'alert' : undefined}
          data-testid={forbidden ? 'state-forbidden' : 'state-error'}
        >
          <EmptyState
            variant="plain"
            kind={forbidden ? 'forbidden' : 'error'}
            title={title}
            description={forbidden ? LIST_FAILURE_TEXT.forbidden[1] : LOAD_FAILED}
            action={
              <div className="flex flex-wrap justify-center gap-2">
                {forbidden && (
                  <Link className="btn-secondary" href="/">
                    Về trang chủ
                  </Link>
                )}
                <button type="button" className="btn-secondary" onClick={reload}>
                  {forbidden ? 'Kiểm tra lại quyền' : 'Thử lại'}
                </button>
              </div>
            }
          >
            <CorrelationId value={correlationId} disclosure />
          </EmptyState>
        </div>
      </SectionCard>
    );
  }
  const pending = cancel.state;
  const target = pending && view.items.find((i) => i.id === pending.id);
  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <h2 className="text-sm font-medium">Tổng hợp các yêu cầu đã tải</h2>
        <div className="grid gap-3 sm:grid-cols-3">
          {(
            [
              ['REQUESTED', Truck],
              ['HANDED_OVER', PackageCheck],
              ['CANCELLED', X],
            ] as const
          ).map(([state, Icon]) => {
            const count = view.items.filter((item) => item.status === state).length;
            return (
              <StatCard
                key={state}
                label={STATUS_LABEL[state]}
                value={count}
                tone={count ? STATUS_TONE[state] : 'neutral'}
                icon={Icon}
              />
            );
          })}
        </div>
      </div>
      <SectionCard ariaLabel="Yêu cầu lấy hàng trong ngày" testId="pickup-list">
        <div className="space-y-3">
          <CorrelationId value={view.correlationId} disclosure />
          {view.items.length === 0 ? (
            <EmptyState
              variant="plain"
              kind="filtered"
              title="Chưa có yêu cầu lấy hàng"
              description={
                'Chưa có yêu cầu lấy hàng nào cho ngày ' + date + ' trong phạm vi bạn được xem.'
              }
              testId="pickup-list-empty"
            />
          ) : (
            <ul className="divide-y divide-(--border-subtle)">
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
        </div>
      </SectionCard>
    </div>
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
  const label = CARRIER_LABEL[item.carrier_code] + ' · ' + SHIFT_LABEL[item.shift];
  const windowLabel =
    'Từ ' +
    formatVietnamTime(item.window_start) +
    ' đến ' +
    formatVietnamTime(item.window_end) +
    ' · ' +
    item.shipment_ids.length +
    ' kiện';
  return (
    <li
      className="grid min-w-0 gap-2 py-3 text-sm md:grid-cols-4 md:items-center"
      data-testid="pickup-row"
    >
      <p className="clamp-2 min-w-0 font-medium text-(--text-primary)" title={label}>
        {label}
      </p>
      <p className="clamp-2 min-w-0 text-(--text-secondary) tabular-nums" title={windowLabel}>
        {windowLabel}
      </p>
      <div>
        <StatusBadge
          tone={STATUS_TONE[item.status]}
          label={STATUS_LABEL[item.status]}
          testId="pickup-status"
        />
      </div>
      <div className="flex flex-wrap gap-2 md:justify-end">
        <Link
          className="btn-secondary"
          href={'/pickups/' + encodeURIComponent(item.id) + '/handover'}
          aria-label="Bàn giao"
          title="Bàn giao"
        >
          <Handshake aria-hidden="true" size={16} />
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
              aria-label={sending ? 'Đang hủy…' : 'Hủy yêu cầu'}
              title={sending ? 'Đang hủy…' : 'Hủy yêu cầu'}
            >
              <X aria-hidden="true" size={16} />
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
      {failed && (
        <div className="md:col-span-4">
          <Notice error={failed} />
        </div>
      )}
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
      {error.kind !== 'expired' && <CorrelationId value={error.correlationId} disclosure />}
    </div>
  );
}
