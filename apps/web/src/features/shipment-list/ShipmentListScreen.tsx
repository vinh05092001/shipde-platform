'use client';

import React, { useContext, useState } from 'react';
import Link from 'next/link';
import { AlertTriangle, Lock, Printer, RefreshCw, Truck } from 'lucide-react';
import type { ShipmentListItem } from '@shipde/contracts';
import { ShellTargets } from '@/components/shell/AppShell';
import { CorrelationId } from '@/components/notifications/StatePanels';
import { EmptyState } from '@/components/ui/EmptyState';
import { SectionCard } from '@/components/ui/SectionCard';
import { StatusBadge, shipmentStatusTone } from '@/components/ui/StatusBadge';
import { MAX_PRINT_IDS } from '@/features/labels/label-print-api';
import { formatVnd } from '@/features/orders/source-order/form-model';
import { CARRIER_LABEL, STATUS_LABEL } from '@/features/tracking/labels';
import { formatVietnamTime } from '@/features/tracking/timestamp';
import { ShipmentFilterForm } from './ShipmentFilterForm';
import {
  NO_FILTERS,
  hasFilters,
  shortId,
  type ShipmentListError,
  type WarehouseOption,
} from './api';
import { useShipmentList } from './useShipmentList';

const BUTTON = 'inline-flex h-10 items-center gap-2 rounded-md px-4';
const CELL = 'px-3 py-2';

function warehouseLabel(id: string | null, warehouses: WarehouseOption[] | null) {
  if (id === null) return <span className="text-(--text-muted)">—</span>;
  const known = warehouses?.find((option) => option.id === id.toLowerCase());
  if (known) return known.name;
  return (
    <span className="font-mono text-xs" title={id}>
      {shortId(id)}
    </span>
  );
}

function Row({
  item,
  warehouses,
  selectable,
  selected,
  onToggle,
}: {
  item: ShipmentListItem;
  warehouses: WarehouseOption[] | null;
  selectable: boolean;
  selected: boolean;
  onToggle: (id: string) => void;
}) {
  return (
    <tr data-testid={`shipment-row-${item.id}`} className="border-t border-(--border-subtle)">
      {selectable && (
        <td className={CELL}>
          <input
            type="checkbox"
            className="h-4 w-4"
            checked={selected}
            aria-label={`Chọn vận đơn ${item.tracking_code} để in nhãn`}
            onChange={() => onToggle(item.id)}
          />
        </td>
      )}
      <td className={`${CELL} whitespace-nowrap`}>
        <Link
          href={`/tracking/${encodeURIComponent(item.tracking_code)}`}
          className="font-mono text-(--primary) underline-offset-2 hover:underline"
        >
          {item.tracking_code}
        </Link>
      </td>
      <td className={`${CELL} whitespace-nowrap`}>{CARRIER_LABEL[item.carrier_code]}</td>
      <td className={`${CELL} whitespace-nowrap`}>
        <StatusBadge
          status={item.status}
          tone={shipmentStatusTone(item.status)}
          label={STATUS_LABEL[item.status]}
        />
      </td>
      <td className={`${CELL} font-mono text-xs break-all`}>
        {item.order_code || <span className="text-(--text-muted)">—</span>}
      </td>
      <td className={CELL}>{item.recipient_name}</td>
      <td className={`${CELL} whitespace-nowrap text-right tabular-nums`}>
        {formatVnd(item.cod_amount)}
      </td>
      <td className={`${CELL} whitespace-nowrap tabular-nums`}>
        <time dateTime={item.created_at}>{formatVietnamTime(item.created_at)}</time>
      </td>
      <td className={CELL}>{warehouseLabel(item.warehouse_id, warehouses)}</td>
    </tr>
  );
}

function Locked({ error, onSignIn }: { error: ShipmentListError; onSignIn: () => void }) {
  const session = error.kind === 'session';
  return (
    <section
      role="alert"
      data-testid={`shipment-list-${error.kind}`}
      className="modern-card space-y-2 p-5"
    >
      <h2 className="flex items-center gap-2 font-semibold">
        <Lock aria-hidden="true" className="h-4 w-4 text-(--status-warn-text)" />
        {session
          ? 'Phiên đăng nhập không còn hiệu lực'
          : 'Bạn không có quyền xem danh sách vận đơn'}
      </h2>
      <p className="text-sm text-(--text-secondary)">
        {session
          ? 'Danh sách đã được ẩn. Hãy đăng nhập lại để xem tiếp.'
          : 'Cần quyền theo dõi vận đơn (shipment:track_exceptions). Danh sách đã được ẩn; liên hệ chủ shop nếu bạn cần quyền này.'}
      </p>
      <CorrelationId value={error.correlationId} />
      {session ? (
        <Link href="/" className={`btn-primary ${BUTTON}`} onClick={onSignIn}>
          Đăng nhập lại
        </Link>
      ) : (
        <Link href="/" className={`btn-secondary ${BUTTON}`}>
          Về tổng quan
        </Link>
      )}
    </section>
  );
}

export interface ShipmentListScreenProps {
  /** The stored session token; mount with `key` = token so another session starts empty. */
  token: string;
  /** Ends this session (only if it is still the stored one) before the login entry opens. */
  onSignIn: () => void;
}

/**
 * FEAT-SHP-08 Slice B: the shop's shipments from GET /api/v1/shipments, newest first, in the
 * reader's scope, with filters kept in the page address and "Tải thêm" cursor paging.
 */
export function ShipmentListScreen({ token, onSignIn }: ShipmentListScreenProps) {
  const { view, filters, lock, loading, warehouses, apply, refresh, loadMore } =
    useShipmentList(token);
  const canPrint = useContext(ShellTargets).some((target) => target.id === 'shipment-labels');
  const [selected, setSelected] = useState<readonly string[]>([]);
  if (lock) return <Locked error={lock} onSignIn={onSignIn} />;
  const filtered = hasFilters(filters);
  const shownIds = new Set(view.items?.map((item) => item.id));
  // Only rows on screen count: a new load drops the selection of rows no longer shown.
  const chosen = selected.filter((id) => shownIds.has(id));
  const toggle = (id: string) =>
    setSelected((prev) =>
      prev.includes(id)
        ? prev.filter((other) => other !== id)
        : [...prev.filter((other) => shownIds.has(other)), id]
    );

  let body: React.ReactNode;
  if (view.error?.kind === 'invalid_filter') {
    body = (
      <div role="alert" data-testid="shipment-list-invalid-filter" className="space-y-1 text-sm">
        <p className="font-semibold">Bộ lọc không được chấp nhận</p>
        <p className="text-(--text-secondary)">Sửa giá trị lọc rồi lọc lại, hoặc xóa bộ lọc.</p>
        <CorrelationId value={view.error.correlationId} />
      </div>
    );
  } else if (view.error) {
    body = (
      <div role="alert" data-testid="shipment-list-error" className="space-y-2">
        <p className="flex items-center gap-2 font-semibold">
          <AlertTriangle aria-hidden="true" className="h-4 w-4 text-(--status-risk-text)" />
          Không tải được danh sách vận đơn
        </p>
        <p className="text-sm text-(--text-secondary)">
          Máy chủ chưa trả lời được hoặc trả về dữ liệu không đúng định dạng. Danh sách chỉ đọc nên
          không có dữ liệu nào bị thay đổi.
        </p>
        <CorrelationId value={view.error.correlationId} />
        <button
          type="button"
          data-testid="shipment-list-retry"
          className={`btn-secondary ${BUTTON}`}
          onClick={refresh}
        >
          Thử lại
        </button>
      </div>
    );
  } else if (!view.items) {
    body = (
      <div role="status" data-testid="shipment-list-loading" className="space-y-2">
        <span className="sr-only">Đang tải danh sách vận đơn…</span>
        {[0, 1, 2, 3].map((row) => (
          <div
            key={row}
            aria-hidden="true"
            className="h-9 animate-pulse rounded bg-(--bg-subtle)"
          />
        ))}
      </div>
    );
  } else if (view.items.length === 0) {
    body = filtered ? (
      <EmptyState
        icon={Truck}
        testId="shipment-list-filtered-empty"
        title="Không có vận đơn khớp bộ lọc"
        description="Thử bỏ bớt điều kiện lọc hoặc đổi khoảng ngày."
        variant="plain"
        action={
          <button
            type="button"
            data-testid="shipment-list-empty-clear"
            className={`btn-secondary ${BUTTON}`}
            onClick={() => apply(NO_FILTERS)}
          >
            Xóa lọc
          </button>
        }
      >
        <CorrelationId value={view.correlationId} />
      </EmptyState>
    ) : (
      <EmptyState
        icon={Truck}
        testId="shipment-list-empty"
        title="Chưa có vận đơn"
        description="Vận đơn tạo từ đơn hàng trong phạm vi bạn được xem sẽ hiện ở đây, mới nhất trước."
        variant="plain"
      >
        <CorrelationId value={view.correlationId} />
      </EmptyState>
    );
  } else {
    const columns = [
      'Mã vận đơn',
      'Hãng',
      'Trạng thái',
      'Mã đơn',
      'Người nhận',
      'COD',
      'Ngày tạo',
      'Kho',
    ];
    body = (
      <>
        <div className="overflow-x-auto" data-testid="shipment-list-scroll">
          <table data-testid="shipment-list-table" className="w-full min-w-4xl text-left text-sm">
            <caption className="sr-only">Vận đơn của cửa hàng, mới nhất trước</caption>
            <thead className="text-xs text-(--text-secondary)">
              <tr>
                {canPrint && (
                  <th scope="col" className={`${CELL} font-medium`}>
                    <span className="sr-only">Chọn để in nhãn</span>
                  </th>
                )}
                {columns.map((column) => (
                  <th
                    key={column}
                    scope="col"
                    className={`${CELL} font-medium ${column === 'COD' ? 'text-right' : ''}`}
                  >
                    {column}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {view.items.map((item) => (
                <Row
                  key={item.id}
                  item={item}
                  warehouses={warehouses}
                  selectable={canPrint}
                  selected={chosen.includes(item.id)}
                  onToggle={toggle}
                />
              ))}
            </tbody>
          </table>
        </div>
        {view.moreError && (
          <div role="alert" data-testid="shipment-list-more-error" className="space-y-1 text-sm">
            <p>Không tải thêm được vận đơn. Các vận đơn đã hiển thị vẫn giữ nguyên.</p>
            <CorrelationId value={view.moreError.correlationId} />
          </div>
        )}
        {view.nextCursor && (
          <button
            type="button"
            data-testid="shipment-list-load-more"
            className={`btn-secondary ${BUTTON}`}
            disabled={view.loadingMore}
            onClick={loadMore}
          >
            {view.loadingMore ? 'Đang tải…' : view.moreError ? 'Thử tải thêm lại' : 'Tải thêm'}
          </button>
        )}
        <p data-testid="shipment-list-count" className="text-xs text-(--text-secondary)">
          Đang hiển thị {view.items.length} vận đơn{view.nextCursor ? ', còn vận đơn cũ hơn' : ''}.
        </p>
        <CorrelationId value={view.correlationId} />
      </>
    );
  }

  const printable = chosen.slice(0, MAX_PRINT_IDS);
  const actions = (
    <>
      {canPrint && chosen.length > 0 && (
        <Link
          data-testid="shipment-list-print"
          href={`/shipments/labels?ids=${printable.join(',')}`}
          className={`btn-primary ${BUTTON}`}
        >
          <Printer aria-hidden="true" className="h-4 w-4" />
          In nhãn {printable.length} vận đơn
        </Link>
      )}
      <button
        type="button"
        data-testid="shipment-list-refresh"
        className={`btn-secondary ${BUTTON}`}
        disabled={loading || view.loadingMore}
        onClick={refresh}
      >
        <RefreshCw aria-hidden="true" className="h-4 w-4" />
        Tải lại
      </button>
    </>
  );
  return (
    <div className="console-stack min-w-0">
      <SectionCard ariaLabel="Bộ lọc vận đơn">
        <ShipmentFilterForm
          applied={filters}
          warehouses={warehouses}
          pending={loading || view.loadingMore}
          onApply={apply}
        />
      </SectionCard>
      <SectionCard
        title="Vận đơn"
        description={filtered ? 'Theo bộ lọc đang áp dụng' : 'Tất cả vận đơn trong phạm vi của bạn'}
        actions={actions}
        testId="shipment-list-card"
      >
        <div className="min-w-0 space-y-4">
          {view.restarted && view.items && (
            <p
              role="status"
              data-testid="shipment-list-restarted"
              className="text-sm text-(--status-warn-text)"
            >
              Vị trí tải thêm không còn hợp lệ, danh sách đã được tải lại từ vận đơn mới nhất.
            </p>
          )}
          {canPrint && chosen.length > MAX_PRINT_IDS && (
            <p role="status" className="text-xs text-(--status-warn-text)">
              Mỗi lần in tối đa {MAX_PRINT_IDS} vận đơn; chỉ {MAX_PRINT_IDS} vận đơn chọn đầu tiên
              được in.
            </p>
          )}
          {body}
        </div>
      </SectionCard>
    </div>
  );
}
