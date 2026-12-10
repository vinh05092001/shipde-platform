'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { SourceOrder } from '@shipde/contracts';
import { OrderDraftEntry } from '@/features/shipment-drafts/OrderDraftEntry';
import {
  fetchSourceOrder,
  fetchWarehouse,
  requestError,
  type OrderRequestError,
  type WarehouseOption,
} from './api';
import { FEE_PAYER_LABELS, formatVnd } from './form-model';
import { LoadFailure } from './LoadFailure';

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-3 gap-3 py-2 border-b border-[var(--border-subtle)]">
      <dt className="text-[var(--text-muted)]">{label}</dt>
      <dd className="col-span-2 text-[var(--text-primary)]">{children}</dd>
    </div>
  );
}

/**
 * Read-only order as the API returned it. Masked values stay masked; the UI never guesses them.
 * The sender warehouse is named when it could be read, otherwise shown by its id.
 */
export function SourceOrderDetail({
  order,
  warehouse,
}: {
  order: SourceOrder;
  warehouse?: WarehouseOption | null;
}) {
  const parcel = order.parcels[0];
  const dims =
    parcel && parcel.length_cm !== null
      ? `${parcel.length_cm} × ${parcel.width_cm} × ${parcel.height_cm} cm`
      : 'Không nhập';
  const address = [
    order.address.line1,
    order.address.ward,
    order.address.district,
    order.address.province,
  ]
    .filter(Boolean)
    .join(', ');
  return (
    <section
      data-testid="source-order-detail"
      aria-labelledby="source-order-title"
      className="max-w-4xl"
    >
      <h2 id="source-order-title" className="text-base font-semibold text-[var(--text-primary)]">
        Đơn <span className="font-mono">{order.source_order_code}</span>
      </h2>
      {order.pii_masked && (
        <p className="mt-2 text-sm text-[var(--status-warn-text)]">
          Số điện thoại và địa chỉ đang được che. Cần quyền pii:unmask để xem đầy đủ.
        </p>
      )}
      <dl className="mt-4 text-sm">
        <Row label="Nguồn">
          {order.source_system === 'MANUAL' ? 'Nhập tay' : order.source_system}
        </Row>
        <Row label="Kho gửi">
          {warehouse ? (
            <>
              <span className="font-mono">{warehouse.code}</span> · {warehouse.name}
            </>
          ) : order.warehouse_id ? (
            <span className="font-mono">{order.warehouse_id}</span>
          ) : (
            'Không có'
          )}
        </Row>
        <Row label="Người nhận">
          {order.recipient.name} · <span className="font-mono">{order.recipient.phone}</span>
        </Row>
        <Row label="Địa chỉ">{address}</Row>
        <Row label="Mặt hàng">
          <ol className="flex flex-col gap-1">
            {order.items.map((item) => (
              <li key={item.line_no}>
                {item.line_no}. {item.name}
                {item.sku && (
                  <span className="font-mono text-[var(--text-muted)]"> ({item.sku})</span>
                )}
                <span className="tabular-nums"> × {item.quantity}</span>
              </li>
            ))}
          </ol>
        </Row>
        {parcel && (
          <Row label="Kiện hàng">
            <span className="tabular-nums">{parcel.weight_gram.toLocaleString('vi-VN')} g</span> ·{' '}
            {dims}
          </Row>
        )}
        {parcel && (
          <Row label="Giá trị khai báo">
            <span className="tabular-nums">{formatVnd(parcel.declared_value_vnd)}</span>
          </Row>
        )}
        <Row label="Thu hộ COD">
          <span className="tabular-nums">{formatVnd(order.expected_cod_vnd)}</span>
        </Row>
        <Row label="Bên trả phí">
          {order.fee_payer ? FEE_PAYER_LABELS[order.fee_payer] : 'Chưa ghi nhận'}
        </Row>
        <Row label="Ghi chú">{order.note ?? 'Không có'}</Row>
        <Row label="Tạo lúc">
          <span className="tabular-nums">{new Date(order.created_at).toLocaleString('vi-VN')}</span>
        </Row>
      </dl>
      {/* FEAT-SHP-01 Slice C (D14): the order's next step, its shipment draft. */}
      <div className="mt-6">
        <OrderDraftEntry orderId={order.id} />
      </div>
    </section>
  );
}

/** `/orders/{id}`: loads one order with loading, not-found, forbidden and retryable error states. */
export function SourceOrderDetailLoader({ orderId }: { orderId: string }) {
  const [order, setOrder] = useState<SourceOrder | null>(null);
  const [warehouse, setWarehouse] = useState<WarehouseOption | null>(null);
  const [failure, setFailure] = useState<OrderRequestError | null>(null);
  const latest = useRef(0);

  const load = useCallback(async () => {
    // Only the newest request may settle the view; a late reply for an older one is dropped.
    const request = ++latest.current;
    setOrder(null);
    setWarehouse(null);
    setFailure(null);
    try {
      const loaded = await fetchSourceOrder(orderId);
      const origin = loaded.warehouse_id ? await fetchWarehouse(loaded.warehouse_id) : null;
      if (request !== latest.current) return;
      setWarehouse(origin);
      setOrder(loaded);
    } catch (caught) {
      if (request === latest.current) setFailure(requestError(caught));
    }
  }, [orderId]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial order fetch
    void load();
  }, [load]);

  if (failure)
    return (
      <LoadFailure
        failure={failure}
        permission="order:view"
        notFound="Không tìm thấy đơn này trong phạm vi của bạn."
        onRetry={load}
      />
    );
  if (!order)
    return (
      <p role="status" aria-busy="true" className="text-sm text-[var(--text-muted)]">
        Đang tải đơn…
      </p>
    );
  return <SourceOrderDetail order={order} warehouse={warehouse} />;
}
