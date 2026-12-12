'use client';

import { comparisonSearch } from '@/features/shipment-create/comparison-choice';
import Link from 'next/link';
import React, { useCallback, useContext, useEffect, useState } from 'react';
import type { ShopProfile, SourceOrder } from '@shipde/contracts';
import { ClipboardPlus } from 'lucide-react';
import { EmptyState } from '@/components/ui/EmptyState';
import { PageHeader } from '@/components/ui/PageHeader';
import { ShellPermissions } from '@/components/shell/AppShell';
import {
  fetchPreferredWarehouseId,
  fetchSenderWarehouses,
  fetchShopDefaultFeePayer,
  requestError,
  type OrderRequestError,
  type WarehouseOption,
} from './api';
import { LoadFailure } from './LoadFailure';
import { SourceOrderDetail } from './SourceOrderDetail';
import { SourceOrderForm } from './SourceOrderForm';

/**
 * `/orders/new`: loads sender warehouses and optional profile defaults before mounting the form.
 * A saved order opens in place and the address bar moves to `/orders/{id}`.
 */
export function NewSourceOrder() {
  const [warehouses, setWarehouses] = useState<WarehouseOption[] | null>(null);
  const [preferredId, setPreferredId] = useState<string | null>(null);
  const [defaultFeePayer, setDefaultFeePayer] = useState<ShopProfile['default_fee_payer'] | null>(
    null
  );
  const permissions = useContext(ShellPermissions);
  // A grant refresh must not restart initialization and discard the current draft.
  const [canReadShopProfile] = useState(
    () =>
      permissions === null ||
      permissions.includes('iam:shop_view') ||
      permissions.includes('iam:shop_config')
  );
  const [failure, setFailure] = useState<OrderRequestError | null>(null);
  const [saved, setSaved] = useState<SourceOrder | null>(null);
  const [formKey, setFormKey] = useState(0);

  const load = useCallback(async () => {
    setWarehouses(null);
    setFailure(null);
    try {
      // A missing or inaccessible profile falls back to the normal manual form.
      const [list, preferred, payer] = await Promise.all([
        fetchSenderWarehouses(),
        fetchPreferredWarehouseId(),
        canReadShopProfile ? fetchShopDefaultFeePayer() : null,
      ]);
      setPreferredId(preferred);
      setDefaultFeePayer(payer);
      setWarehouses(list);
    } catch (caught) {
      setFailure(requestError(caught));
    }
  }, [canReadShopProfile]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial warehouse fetch
    void load();
  }, [load]);

  const opened = (order: SourceOrder) => {
    window.history.replaceState(
      null,
      '',
      `/orders/${encodeURIComponent(order.id)}${comparisonSearch(window.location.search)}`
    );
    setSaved(order);
  };
  const another = () => {
    window.history.replaceState(null, '', '/orders/new');
    setSaved(null);
    setFormKey((key) => key + 1);
  };

  return (
    <main className="console-page flex min-w-0 flex-col gap-4 md:p-6!">
      {!saved && <PageHeader title="Tạo đơn" icon={ClipboardPlus} />}
      {saved ? (
        <>
          <p role="status" className="text-sm text-(--status-ok-text)">
            Đã lưu đơn {saved.source_order_code}.
          </p>
          <SourceOrderDetail
            order={saved}
            onAnother={another}
            warehouse={warehouses?.find((w) => w.id === saved.warehouse_id)}
          />
        </>
      ) : failure ? (
        <LoadFailure
          failure={failure}
          design="empty-state"
          permission="xem kho hàng"
          notFound="Không tìm thấy danh sách kho."
          onRetry={load}
        />
      ) : !warehouses ? (
        <div
          role="status"
          aria-label="Đang tải kho gửi"
          aria-busy="true"
          className="modern-card min-h-96 max-w-4xl bg-(--bg-subtle) sm:min-h-144"
        />
      ) : warehouses.length === 0 ? (
        <NoSenderWarehouse />
      ) : (
        <SourceOrderForm
          key={formKey}
          warehouses={warehouses}
          preferredWarehouseId={preferredId}
          defaultFeePayer={defaultFeePayer}
          onCreated={opened}
        />
      )}
    </main>
  );
}

/**
 * No active sender warehouse. Adding one needs iam:shop_config (POST /warehouses), so a role
 * without it is told to ask the owner instead of being sent to a screen it cannot use. Outside
 * the shell (no ShellPermissions) the link stays and the API decides.
 */
export function NoSenderWarehouse() {
  const shellPermissions = useContext(ShellPermissions);
  const canManageWarehouses = shellPermissions?.includes('iam:shop_config') ?? true;
  return (
    <EmptyState
      title="Chưa có kho gửi đang hoạt động."
      testId="no-warehouse"
      className="max-w-4xl"
      action={
        canManageWarehouses && (
          <Link className="btn-secondary" href="/settings/warehouses">
            Quản lý kho
          </Link>
        )
      }
    >
      {!canManageWarehouses && (
        <p data-testid="no-warehouse-ask-owner" className="text-(--text-secondary)">
          Nhờ chủ shop thêm kho gửi.
        </p>
      )}
    </EmptyState>
  );
}
