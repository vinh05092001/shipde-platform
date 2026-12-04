'use client';

import Link from 'next/link';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { CorrelationId } from '@/components/notifications/StatePanels';
import { ORDER_FAILURE_TEXT, TONE_CLASS } from './labels';
import { getOrderView, OrderViewError, type OrderView as Order } from './order-view-api';

type State =
  | { kind: 'loading' }
  | { kind: 'shown'; order: Order; correlationId: string }
  | { kind: 'failed'; error: OrderViewError };

const VND = new Intl.NumberFormat('vi-VN');
const TIME = new Intl.DateTimeFormat('vi-VN', {
  dateStyle: 'short',
  timeStyle: 'short',
  timeZone: 'Asia/Ho_Chi_Minh',
});

/**
 * FEAT-SRC-02 Slice B2 (D24, D25): one row's order read over getOrder and shown in place, exactly
 * as served. Unmounting (closing the row, leaving the screen) aborts the read.
 */
export function OrderView({
  token,
  orderId,
  onExpired,
}: {
  token: string;
  orderId: string;
  onExpired: () => void;
}) {
  const [state, setState] = useState<State>({ kind: 'loading' });
  const inFlight = useRef<AbortController | null>(null);

  /** Reads the order; the caller has already put the view in its loading state. */
  const read = useCallback(() => {
    inFlight.current?.abort();
    const controller = new AbortController();
    inFlight.current = controller;
    getOrderView(token, orderId, onExpired, controller.signal).then(
      ({ order, correlationId }) => {
        if (!controller.signal.aborted) setState({ kind: 'shown', order, correlationId });
      },
      (caught: unknown) => {
        if (controller.signal.aborted) return;
        const error =
          caught instanceof OrderViewError ? caught : new OrderViewError('unavailable', null);
        setState({ kind: 'failed', error });
      }
    );
  }, [token, orderId, onExpired]);

  useEffect(() => {
    read();
    return () => inFlight.current?.abort();
  }, [read]);
  const retry = () => {
    setState({ kind: 'loading' });
    read();
  };

  const testId = `order-view-${orderId}`;
  if (state.kind === 'loading')
    return (
      <p role="status" data-testid={testId} className="text-xs text-(--text-muted)">
        Đang tải đơn…
      </p>
    );
  if (state.kind === 'failed') {
    const { kind, correlationId } = state.error;
    const [title, detail] = ORDER_FAILURE_TEXT[kind];
    return (
      <div
        role="alert"
        data-testid={testId}
        data-state={kind}
        className={`space-y-1 rounded border p-2 text-xs ${TONE_CLASS[kind === 'unavailable' ? 'risk' : 'warn']}`}
      >
        <p className="font-semibold">{title}</p>
        <p>{detail}</p>
        <CorrelationId value={correlationId} />
        {kind === 'expired' && (
          <Link className="btn-secondary" href="/" onClick={onExpired}>
            Đăng nhập lại
          </Link>
        )}
        {kind === 'unavailable' && (
          <button type="button" className="btn-secondary" onClick={retry}>
            Thử lại
          </button>
        )}
      </div>
    );
  }
  const { order } = state;
  const place = [order.address.ward, order.address.district, order.address.province]
    .filter(Boolean)
    .join(', ');
  return (
    <div data-testid={testId} data-state="shown" className="space-y-1 rounded border p-2 text-xs">
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
        <dt>Mã đơn</dt>
        <dd className="font-mono break-all">{order.source_order_code}</dd>
        <dt>Nguồn</dt>
        <dd>{order.source_system}</dd>
        <dt>Người nhận</dt>
        <dd>
          {order.recipient.name} · {order.recipient.phone}
        </dd>
        <dt>Địa chỉ</dt>
        <dd>
          {order.address.line1}, {place}
        </dd>
        <dt>Tiền thu hộ</dt>
        <dd>{VND.format(order.expected_cod_vnd)} ₫</dd>
        <dt>Số mặt hàng</dt>
        <dd>{order.item_count}</dd>
        <dt>Tạo lúc</dt>
        <dd>{TIME.format(new Date(order.created_at))}</dd>
      </dl>
      {order.pii_masked && (
        <p data-testid="order-view-masked" className="text-(--text-muted)">
          Số điện thoại và địa chỉ đã che (cần quyền pii:unmask để xem đầy đủ).
        </p>
      )}
      <CorrelationId value={state.correlationId} />
    </div>
  );
}
