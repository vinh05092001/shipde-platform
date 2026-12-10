'use client';

import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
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
import {
  BadgeCheck,
  Banknote,
  Clock3,
  LockKeyhole,
  Package,
  PackageSearch,
  ReceiptText,
  Truck,
  UserRound,
  Warehouse,
} from 'lucide-react';
import { PageHeader } from '@/components/ui/PageHeader';
import { SectionCard } from '@/components/ui/SectionCard';
import { StatCard } from '@/components/ui/StatCard';
import { EmptyState } from '@/components/ui/EmptyState';
import { StatusBadge, shipmentStatusTone } from '@/components/ui/StatusBadge';
import { SHIPMENT_STATUS_LABEL } from '@/features/exceptions/labels';
import { SOURCE_LABEL } from '@/features/order-ingestion/labels';
import { formatVietnamTime } from '@/features/tracking/timestamp';
import { LookupId } from './SubmitFeedback';

const sourceLabels = new Map(Object.entries({ MANUAL: 'Nhập tay', ...SOURCE_LABEL }));

function ShippingStatus({ status }: { status: SourceOrder['shipping_status'] }) {
  if (status && !Object.hasOwn(SHIPMENT_STATUS_LABEL, status)) {
    return <code className="text-(--text-muted)">{status}</code>;
  }
  return (
    <StatusBadge
      icon={Truck}
      tone={status ? shipmentStatusTone(status) : 'neutral'}
      label={status ? SHIPMENT_STATUS_LABEL[status] : 'Chưa cập nhật vận chuyển'}
    />
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4 border-b border-(--border-subtle) py-2 last:border-0">
      <dt className="shrink-0 text-(--text-muted)">{label}</dt>
      <dd className="min-w-0 text-right tabular-nums">{children}</dd>
    </div>
  );
}

function DetailHeader({
  order,
  secondaryAction,
}: {
  order?: SourceOrder;
  secondaryAction?: React.ReactNode;
}) {
  return (
    <PageHeader
      title="Chi tiết đơn hàng"
      icon={ReceiptText}
      description={
        order ? (
          <>
            Đơn <span className="font-mono break-all">{order.source_order_code}</span>
          </>
        ) : (
          'Thông tin người nhận, kiện hàng và thanh toán.'
        )
      }
      meta={order && <ShippingStatus status={order.shipping_status} />}
      secondaryActions={secondaryAction}
      primaryAction={order && <OrderDraftEntry orderId={order.id} />}
    />
  );
}

export function SourceOrderDetail({
  order,
  warehouse,
  onAnother,
}: {
  order: SourceOrder;
  warehouse?: WarehouseOption | null;
  onAnother?: () => void;
}) {
  const paymentTitle = useId();
  const parcel = order.parcels[0];
  const cod = formatVnd(order.expected_cod_vnd);
  const address = [
    order.address.line1,
    order.address.ward,
    order.address.district,
    order.address.province,
  ]
    .filter(Boolean)
    .join(', ');
  const initials = order.recipient.name
    .trim()
    .split(/\s+/)
    .slice(-2)
    .map((word) => word[0])
    .join('')
    .toLocaleUpperCase('vi-VN');
  const source = sourceLabels.get(order.source_system);
  const status = order.shipping_status;
  return (
    <section
      data-testid="source-order-detail"
      aria-label="Chi tiết đơn hàng"
      className="grid min-w-0 gap-4 text-sm"
    >
      <DetailHeader
        order={order}
        secondaryAction={
          onAnother && (
            <button className="btn-secondary" type="button" onClick={onAnother}>
              Tạo đơn khác
            </button>
          )
        }
      />
      <div className="grid min-w-0 items-start gap-4 lg:grid-cols-2">
        <SectionCard
          title="Người nhận"
          icon={UserRound}
          description="Thông tin liên hệ và địa chỉ giao hàng."
        >
          <div className="flex items-center gap-3">
            <span
              aria-hidden="true"
              className="grid size-10 shrink-0 place-items-center rounded-full bg-(--bg-subtle) font-semibold"
            >
              {initials}
            </span>
            <div className="min-w-0">
              <p className="truncate font-semibold" title={order.recipient.name}>
                {order.recipient.name}
              </p>
              <p className="font-mono">{order.recipient.phone}</p>
            </div>
          </div>
          <p className="mt-3 line-clamp-2 break-words" title={address}>
            {address}
          </p>
          {order.pii_masked && (
            <p className="mt-2 text-(--status-warn-text)">
              Số điện thoại và địa chỉ đang được che theo quyền xem của bạn.
            </p>
          )}
        </SectionCard>
        <SectionCard
          title="Thông tin đơn"
          icon={Warehouse}
          description="Nguồn đơn và kho gửi hàng."
        >
          <dl>
            <Row label="Nguồn">
              {source ?? <code className="text-(--text-muted)">{order.source_system}</code>}
            </Row>
            <Row label="Kho gửi">
              {warehouse ? (
                <span className="block truncate" title={warehouse.code + ' · ' + warehouse.name}>
                  <span className="font-mono">{warehouse.code}</span> · {warehouse.name}
                </span>
              ) : order.warehouse_id ? (
                'Chưa có tên kho'
              ) : (
                'Không có'
              )}
            </Row>
            <Row label="Ghi chú">
              <span className="line-clamp-2 break-words" title={order.note ?? undefined}>
                {order.note ?? 'Không có'}
              </span>
            </Row>
          </dl>
        </SectionCard>
        <SectionCard
          title="Kiện hàng"
          icon={Package}
          description="Mặt hàng, số lượng và quy cách đóng gói."
        >
          <ol className="divide-y divide-(--border-subtle)">
            {order.items.map((item) => (
              <li key={item.line_no} className="flex items-center justify-between gap-3 py-2">
                <div className="min-w-0">
                  <p className="truncate font-medium" title={item.name}>
                    {item.name}
                  </p>
                  {item.sku && (
                    <p className="truncate font-mono text-(--text-muted)" title={item.sku}>
                      {item.sku}
                    </p>
                  )}
                </div>
                <span className="whitespace-nowrap tabular-nums">× {item.quantity}</span>
              </li>
            ))}
          </ol>
          {parcel && (
            <dl>
              <Row label="Khối lượng">{parcel.weight_gram.toLocaleString('vi-VN')} g</Row>
              <Row label="Kích thước">
                {parcel.length_cm === null
                  ? 'Không nhập'
                  : [parcel.length_cm, parcel.width_cm, parcel.height_cm].join(' × ') + ' cm'}
              </Row>
            </dl>
          )}
        </SectionCard>
        <section aria-labelledby={paymentTitle} className="grid min-w-0 gap-3">
          <div>
            <h2 className="font-semibold" id={paymentTitle}>
              Thanh toán
            </h2>
            <p className="text-meta text-(--text-secondary)">
              Khoản thu hộ và trách nhiệm trả phí.
            </p>
          </div>
          <div className="grid min-w-0 gap-3 sm:grid-cols-2">
            <StatCard
              label="Thu hộ COD"
              value={cod}
              valueText={cod}
              tone={(order.expected_cod_vnd ?? 0) > 0 ? 'info' : 'neutral'}
              icon={Banknote}
            />
            {parcel && (
              <StatCard
                label="Giá trị khai báo"
                value={formatVnd(parcel.declared_value_vnd)}
                valueText={formatVnd(parcel.declared_value_vnd)}
                tone={(parcel.declared_value_vnd ?? 0) > 0 ? 'brand' : 'neutral'}
                icon={ReceiptText}
              />
            )}
          </div>
          <SectionCard title="Bên trả phí" headingLevel={3}>
            {order.fee_payer ? FEE_PAYER_LABELS[order.fee_payer] : 'Chưa ghi nhận'}
          </SectionCard>
        </section>
      </div>
      <SectionCard
        title="Lịch sử đơn hàng"
        icon={Clock3}
        description="Các mốc đã ghi nhận trên đơn."
      >
        <ol className="grid gap-2">
          <li className="flex flex-wrap items-center gap-2">
            <BadgeCheck size={16} aria-hidden="true" /> Đã tạo đơn{' '}
            <time className="tabular-nums text-(--text-muted)" dateTime={order.created_at}>
              {formatVietnamTime(order.created_at)}
            </time>
          </li>
          {status && order.shipping_status_at && (
            <li className="flex flex-wrap items-center gap-2">
              <Truck size={16} aria-hidden="true" />
              Cập nhật vận chuyển
              <time
                className="tabular-nums text-(--text-muted)"
                dateTime={order.shipping_status_at}
              >
                {formatVietnamTime(order.shipping_status_at)}
              </time>
            </li>
          )}
        </ol>
      </SectionCard>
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

  if (order) return <SourceOrderDetail order={order} warehouse={warehouse} />;
  const forbidden = failure?.status === 403;
  const expired = failure?.status === 401;
  return (
    <div className="grid gap-4">
      <DetailHeader />
      {failure ? (
        <div role="alert" data-testid={forbidden ? 'order-forbidden' : 'order-load-error'}>
          <EmptyState
            icon={forbidden || expired ? LockKeyhole : PackageSearch}
            title={
              forbidden
                ? 'Chưa có quyền xem đơn'
                : expired
                  ? 'Phiên đăng nhập đã hết hạn'
                  : failure.status === 404
                    ? 'Không tìm thấy đơn này'
                    : 'Không tải được đơn hàng'
            }
            description={
              forbidden
                ? 'Liên hệ chủ shop để được cấp quyền xem đơn hàng.'
                : expired
                  ? 'Đăng nhập lại để tiếp tục xem đơn hàng.'
                  : failure.status === 404
                    ? 'Kiểm tra mã đơn và phạm vi kho bạn được phép xem.'
                    : 'Vui lòng thử tải lại thông tin đơn.'
            }
            action={
              forbidden || expired ? (
                <a className="btn-secondary" href={expired ? '/' : '/orders'}>
                  {expired ? 'Đăng nhập lại' : 'Danh sách đơn hàng'}
                </a>
              ) : (
                <button type="button" className="btn-secondary" onClick={load}>
                  Thử lại
                </button>
              )
            }
          >
            {(failure.correlationId || failure.requestId) && (
              <details className="text-sm text-(--text-muted)">
                <summary className="cursor-pointer">Chi tiết kỹ thuật</summary>
                <LookupId failure={failure} />
              </details>
            )}
          </EmptyState>
        </div>
      ) : (
        <p role="status" aria-busy="true" className="text-sm text-(--text-muted)">
          Đang tải đơn…
        </p>
      )}
    </div>
  );
}
