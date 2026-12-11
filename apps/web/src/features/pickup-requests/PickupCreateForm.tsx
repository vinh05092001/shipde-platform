'use client';

import type { PickupRequest } from '@shipde/contracts';
import { PackageCheck } from 'lucide-react';
import Link from 'next/link';
import React, { useEffect, useId, useState } from 'react';
import { CorrelationId } from '@/components/notifications/StatePanels';
import { EmptyState } from '@/components/ui/EmptyState';
import { SectionCard } from '@/components/ui/SectionCard';
import { StatusBadge } from '@/components/ui/StatusBadge';
import { CARRIER_LABEL, SHIFT_LABEL, TONE_CLASS } from '../pickup-handover/labels';
import { formatVietnamTime } from '../tracking/timestamp';
import { CREATE_FAILURE_TEXT, refusalLines } from './create-labels';
import { STATUS_LABEL, STATUS_TONE } from './list-labels';
import { type CreateError, keepsKey, parseIds, sameInput, type Shift } from './pickup-create-api';
import { pickupSchedule, type PickupSlot } from './pickup-schedule';
import { useCreatePickup } from './useCreatePickup';

/**
 * FEAT-PUP-01 Slice B2 (D16–D18): request one pickup for the selected shipments over
 * createPickupRequest. The carrier account and warehouse come from the shipments, never the form.
 */
export function PickupCreateForm(props: {
  rawIds: string;
  token: string;
  onSignedOut: () => void;
}) {
  const { held, state, send } = useCreatePickup(props.token, props.onSignedOut);
  const inputId = useId();
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    // All cutoffs are on the minute; refresh immediately when returning to a suspended tab.
    const refresh = () => setNow(new Date());
    const nextMinute = (Math.floor(now.getTime() / 60_000) + 1) * 60_000;
    const timer = window.setTimeout(refresh, Math.max(0, nextMinute - Date.now()));
    window.addEventListener('focus', refresh);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('focus', refresh);
    };
  }, [now]);
  const [idsText, setIdsText] = useState(() =>
    (held?.ids ?? props.rawIds.split(','))
      .map((id) => id.trim())
      .filter(Boolean)
      .join('\n')
  );
  const [selection, setSelection] = useState<PickupSlot | null>(held);
  const ids = parseIds(idsText);
  const sending = state.phase === 'sending';
  const retry =
    state.phase === 'failed' && keepsKey(state.error.kind)
      ? state.sent
      : state.phase === 'idle'
        ? held
        : null;
  // The API replays a recorded request before checking its window. Never roll its body forward.
  const exactRetry = retry && selection && ids && sameInput(retry, { ids, ...selection });
  const pinned = sending || exactRetry ? selection : null;
  const schedule = pickupSchedule(now, selection);
  const { date, shift } = pinned ?? schedule.slot;
  const dates =
    pinned && !schedule.dates.includes(date) ? [date, ...schedule.dates] : schedule.dates;
  const openShifts = date === schedule.slot.date ? schedule.shifts : [];
  const shifts = pinned && !openShifts.includes(shift) ? [shift, ...openShifts] : openShifts;
  if (state.phase === 'created')
    return <Created request={state.answer.data} correlationId={state.answer.correlationId} />;
  return (
    <SectionCard ariaLabel="Thông tin yêu cầu lấy hàng">
      <form
        aria-label="Tạo yêu cầu lấy hàng"
        className="space-y-4 text-sm"
        onSubmit={(e) => {
          e.preventDefault();
          if (!ids || sending) return;
          const clock = new Date();
          const current = pickupSchedule(clock, { date, shift }).slot;
          if (!exactRetry && (current.date !== date || current.shift !== shift)) {
            setNow(clock);
            return;
          }
          setSelection({ date, shift });
          send({ ids, date, shift });
        }}
      >
        {held && state.phase === 'idle' && (
          <p
            role="status"
            data-testid="pickup-create-held"
            className={`rounded-lg border p-3 ${TONE_CLASS.warn}`}
          >
            Yêu cầu gửi lần trước chưa được xác nhận. Gửi lại với cùng vận đơn, ngày và ca để kiểm
            tra: nếu đã ghi nhận, Ship Dễ trả lại đúng yêu cầu đó.
          </p>
        )}
        <details className="space-y-2">
          <summary className="cursor-pointer font-medium">Sửa danh sách vận đơn</summary>
          <label className="block space-y-1">
            <span className="block font-medium">Vận đơn (mỗi dòng một mã, tối đa 100)</span>
            <textarea
              className="modern-input min-h-32 w-full font-mono"
              value={idsText}
              disabled={sending}
              data-testid="pickup-create-ids"
              onChange={(event) => setIdsText(event.target.value)}
            />
          </label>
        </details>
        <p data-testid="pickup-create-count">
          {ids
            ? `${ids.length} vận đơn`
            : 'Danh sách vận đơn chưa hợp lệ: cần 1–100 mã vận đơn hợp lệ.'}
        </p>
        <div className="flex flex-wrap items-end gap-3">
          <div className="space-y-1">
            <label htmlFor={inputId + '-date'} className="block font-medium">
              Ngày lấy hàng
            </label>
            <select
              id={inputId + '-date'}
              className="modern-input"
              value={date}
              disabled={sending}
              data-testid="pickup-create-date"
              onChange={(e) => {
                setSelection(pickupSchedule(now, { date: e.target.value, shift: 'MORNING' }).slot);
              }}
            >
              {dates.map((d) => (
                <option key={d} value={d}>
                  {d === schedule.today ? `${d} (hôm nay)` : d}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1">
            <label htmlFor={inputId + '-shift'} className="block font-medium">
              Ca lấy hàng
            </label>
            <select
              id={inputId + '-shift'}
              className="modern-input"
              value={shift}
              disabled={sending}
              data-testid="pickup-create-shift"
              onChange={(e) => setSelection({ date, shift: e.target.value as Shift })}
            >
              {shifts.map((s) => (
                <option key={s} value={s}>
                  {SHIFT_LABEL[s]}
                  {!openShifts.includes(s) && ' (gửi lại yêu cầu trước)'}
                </option>
              ))}
            </select>
          </div>
        </div>
        <p className="text-xs text-(--text-secondary)">
          Tài khoản hãng và kho lấy hàng lấy theo các vận đơn; mọi vận đơn phải cùng một tài khoản
          và một kho. Chưa gửi gì cho hãng vận chuyển.
        </p>
        {state.phase === 'failed' && <Failure error={state.error} sentIds={state.sent.ids} />}
        <div className="flex flex-wrap gap-2">
          <button
            type="submit"
            className="btn-primary"
            disabled={!ids || sending}
            data-testid="pickup-create-submit"
          >
            {sending ? 'Đang gửi…' : state.phase === 'failed' ? 'Gửi lại' : 'Yêu cầu lấy hàng'}
          </button>
          <Link className="btn-secondary" href="/pickups">
            Về danh sách yêu cầu
          </Link>
        </div>
      </form>
    </SectionCard>
  );
}

const createFailureTestId = (kind: CreateError['kind']) =>
  'pickup-create-' + kind.replace(/_/g, '-');

/** D18: fixed sentences only; a 401 shows no lookup code (D15). */
function Failure({ error, sentIds }: { error: CreateError; sentIds: string[] }) {
  const [title, detail] = CREATE_FAILURE_TEXT[error.kind];
  const lines =
    error.kind === 'invalid' || error.kind === 'not_allowed'
      ? refusalLines(error.refusals, sentIds)
      : [];
  return (
    <div
      role={error.kind === 'forbidden' ? 'alert' : undefined}
      data-testid={createFailureTestId(error.kind)}
    >
      <EmptyState
        variant="plain"
        kind={error.kind === 'forbidden' ? 'forbidden' : 'error'}
        title={title}
        description={detail}
      >
        {lines.length > 0 && (
          <ol className="space-y-1 text-left" data-testid="pickup-create-refusals">
            {lines.map((line, i) => (
              <li key={i + ':' + line}>{line}</li>
            ))}
          </ol>
        )}
        {error.kind !== 'expired' && <CorrelationId value={error.correlationId} disclosure />}
      </EmptyState>
    </div>
  );
}

/** D16: the API's own request: status, carrier, shift window and shipment count. */
function Created({ request, correlationId }: { request: PickupRequest; correlationId: string }) {
  return (
    <SectionCard
      ariaLabel="Yêu cầu lấy hàng đã ghi nhận"
      testId="pickup-created"
      className="text-sm"
    >
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="flex min-w-0 items-center gap-2 font-medium">
            <PackageCheck aria-hidden="true" size={16} className="shrink-0" />
            <span className="clamp-2">
              {CARRIER_LABEL[request.carrier_code]} · {request.pickup_date} ·{' '}
              {SHIFT_LABEL[request.shift]}
            </span>
          </p>
          <StatusBadge
            testId="pickup-created-status"
            tone={STATUS_TONE[request.status]}
            label={STATUS_LABEL[request.status]}
          />
        </div>
        <p data-testid="pickup-created-window">
          Từ {formatVietnamTime(request.window_start)} đến {formatVietnamTime(request.window_end)} ·{' '}
          {request.shipment_ids.length} kiện
        </p>
        <CorrelationId value={correlationId} disclosure />
        <div className="flex flex-wrap gap-2">
          <Link className="btn-secondary" href="/pickups">
            Về danh sách yêu cầu
          </Link>
          <Link
            className="btn-secondary"
            href={`/pickups/${encodeURIComponent(request.id)}/handover`}
          >
            Bàn giao
          </Link>
        </div>
      </div>
    </SectionCard>
  );
}
