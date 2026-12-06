'use client';

import Link from 'next/link';
import React, { useCallback, useEffect, useState } from 'react';
import type { SourceOrder } from '@shipde/contracts';
import {
  fetchSenderWarehouses,
  requestError,
  type OrderRequestError,
  type WarehouseOption,
} from './api';
import { LoadFailure } from './LoadFailure';
import { SourceOrderDetail } from './SourceOrderDetail';
import { SourceOrderForm } from './SourceOrderForm';

/**
 * `/orders/new`: loads sender warehouses, then the form. A saved order opens in place and the
 * address bar moves to `/orders/{id}` so a reload reads it back from the API.
 */
export function NewSourceOrder() {
  const [warehouses, setWarehouses] = useState<WarehouseOption[] | null>(null);
  const [failure, setFailure] = useState<OrderRequestError | null>(null);
  const [saved, setSaved] = useState<SourceOrder | null>(null);
  const [formKey, setFormKey] = useState(0);

  const load = useCallback(async () => {
    setWarehouses(null);
    setFailure(null);
    try {
      setWarehouses(await fetchSenderWarehouses());
    } catch (caught) {
      setFailure(requestError(caught));
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial warehouse fetch
    void load();
  }, [load]);

  const opened = (order: SourceOrder) => {
    window.history.replaceState(null, '', `/orders/${encodeURIComponent(order.id)}`);
    setSaved(order);
  };
  const another = () => {
    window.history.replaceState(null, '', '/orders/new');
    setSaved(null);
    setFormKey((key) => key + 1);
  };

  return (
    <div className="flex flex-col gap-4">
      <h1 className="text-lg font-semibold text-[var(--text-primary)]">Tạo đơn thủ công</h1>
      {saved ? (
        <>
          <p role="status" className="text-sm text-[var(--status-ok-text)]">
            Đã lưu đơn {saved.source_order_code}.
          </p>
          <SourceOrderDetail
            order={saved}
            warehouse={warehouses?.find((w) => w.id === saved.warehouse_id)}
          />
          <button type="button" className="btn-secondary self-start" onClick={another}>
            Tạo đơn khác
          </button>
        </>
      ) : failure ? (
        <LoadFailure
          failure={failure}
          permission="xem kho hàng"
          notFound="Không tìm thấy danh sách kho."
          onRetry={load}
        />
      ) : !warehouses ? (
        <p role="status" aria-busy="true" className="text-sm text-[var(--text-muted)]">
          Đang tải kho gửi…
        </p>
      ) : warehouses.length === 0 ? (
        <div data-testid="no-warehouse" className="max-w-4xl text-sm flex flex-col gap-2">
          <p>Chưa có kho đang hoạt động trong phạm vi của bạn, nên chưa tạo được đơn.</p>
          <Link className="btn-secondary self-start" href="/settings/warehouses">
            Mở cài đặt kho hàng
          </Link>
        </div>
      ) : (
        <SourceOrderForm key={formKey} warehouses={warehouses} onCreated={opened} />
      )}
    </div>
  );
}
