'use client';

import { comparisonSearch } from '@/features/shipment-create/comparison-choice';
import { readBrowserSession } from '@/lib/session-transport';
import React, { useContext, useRef, useState } from 'react';
import { PackagePlus } from 'lucide-react';
import { ShellPermissions } from '@/components/shell/AppShell';
import {
  createDraftForOrder,
  newOrderDraftKey,
  OrderDraftError,
  type OrderDraftField,
} from './order-draft-api';

export const SHIPMENT_DRAFT_PERMISSION = 'shipment:create_update';

const FIELD_LABELS: Record<OrderDraftField, string> = {
  weight_gram: 'khối lượng',
  length_cm: 'chiều dài',
  width_cm: 'chiều rộng',
  height_cm: 'chiều cao',
  declared_value_vnd: 'giá trị khai báo',
  cod_vnd: 'tiền thu hộ COD',
  fee_payer: 'bên trả phí',
  note: 'ghi chú',
};

type State =
  | { step: 'idle' }
  | { step: 'sending' }
  | { step: 'opening'; existing: boolean }
  | { step: 'failed'; error: OrderDraftError };

function liveToken(): string | null {
  try {
    return readBrowserSession();
  } catch {
    return null;
  }
}

function failureText(error: OrderDraftError): string {
  switch (error.kind) {
    case 'forbidden':
      return 'Bạn không có quyền tạo vận đơn cho đơn này. Cần quyền tạo/cập nhật vận đơn và quyền trên kho gửi của đơn.';
    case 'not_found':
      return 'Không tìm thấy đơn này trong phạm vi của bạn.';
    case 'unauthenticated':
      return 'Phiên đăng nhập đã hết hạn. Hãy đăng nhập lại rồi tạo vận đơn.';
    case 'rejected': {
      const named = error.fields.map((f) => FIELD_LABELS[f]);
      return named.length > 0
        ? `Đơn chưa đủ thông tin để tạo vận đơn: thiếu hoặc sai ${named.join(', ')}. Chưa có bản nháp nào được tạo.`
        : 'Đơn chưa đủ thông tin để tạo vận đơn. Chưa có bản nháp nào được tạo.';
    }
    default:
      return 'Chưa rõ yêu cầu đã được ghi nhận hay chưa. Bấm "Thử lại": yêu cầu dùng lại cùng khóa nên không tạo thêm bản nháp thứ hai.';
  }
}

/**
 * FEAT-SHP-01 Slice C (D14): the order's entry into the shipment flow. "Tạo vận đơn" creates the
 * shipment draft for this order (content copied from the order, D6) and opens SCR-SHIP-01 at
 * `/shipment-drafts/{id}`, where the carrier create, bulk selection and waybill link already
 * live. An order that already has an open draft opens that draft instead. Shown only to roles
 * holding `shipment:create_update`; outside the shell (no grants known) the API decides.
 */
export function OrderDraftEntry({ orderId }: { orderId: string }) {
  const permissions = useContext(ShellPermissions);
  // One key per order screen: a double click or a retry after an unknown outcome replays the
  // same draft instead of creating a second one (D4).
  const key = useRef<string | null>(null);
  const inFlight = useRef(false);
  const [state, setState] = useState<State>({ step: 'idle' });
  if (permissions && !permissions.includes(SHIPMENT_DRAFT_PERMISSION)) return null;

  const start = async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    key.current ??= newOrderDraftKey();
    setState({ step: 'sending' });
    try {
      const result = await createDraftForOrder(liveToken(), orderId, key.current);
      setState({ step: 'opening', existing: result.kind === 'existing' });
      window.location.assign(
        `/shipment-drafts/${encodeURIComponent(result.draftId)}${comparisonSearch(window.location.search)}`
      );
    } catch (caught) {
      inFlight.current = false;
      const error =
        caught instanceof OrderDraftError ? caught : new OrderDraftError('unavailable', null);
      setState({ step: 'failed', error });
    }
  };

  const busy = state.step === 'sending' || state.step === 'opening';
  const retry = state.step === 'failed' && state.error.kind === 'unavailable';
  const settled = state.step === 'failed' && state.error.kind !== 'unavailable';
  return (
    <section
      data-testid="order-draft-entry"
      aria-labelledby="order-draft-entry-title"
      className="flex min-w-0 max-w-md flex-col gap-2 text-sm"
    >
      <h2 id="order-draft-entry-title" className="sr-only">
        Vận đơn
      </h2>
      <p id="draft-entry-hint" className="sr-only">
        Tạo bản nháp từ đơn này, sau đó chọn tài khoản hãng để gửi vận đơn.
      </p>
      <button
        type="button"
        className="btn-primary inline-flex items-center gap-2 self-start"
        aria-describedby="draft-entry-hint"
        onClick={() => void start()}
        disabled={busy || settled}
        aria-busy={busy}
      >
        <PackagePlus size={16} aria-hidden="true" />
        {retry ? 'Thử lại' : 'Tạo vận đơn'}
      </button>
      {state.step === 'sending' && (
        <p role="status" className="text-[var(--text-muted)]">
          Đang tạo bản nháp vận đơn…
        </p>
      )}
      {state.step === 'opening' && (
        <p role="status" className="text-[var(--status-ok-text)]">
          {state.existing
            ? 'Đơn này đã có bản nháp vận đơn. Đang mở bản nháp…'
            : 'Đã tạo bản nháp vận đơn. Đang mở…'}
        </p>
      )}
      {state.step === 'failed' && (
        <div role="alert" className="text-[var(--status-risk-text)]">
          {failureText(state.error)}
          {state.error.correlationId && (
            <details className="text-(--text-muted)">
              <summary className="cursor-pointer">Chi tiết kỹ thuật</summary>
              <span className="font-mono">Mã tra cứu: {state.error.correlationId}</span>
            </details>
          )}
        </div>
      )}
    </section>
  );
}
