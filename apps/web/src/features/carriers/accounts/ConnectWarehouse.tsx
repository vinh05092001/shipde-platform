import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { listAccountWarehouses, type AccountWarehouse } from './api';

type WarehouseView =
  | { kind: 'idle' | 'loading' | 'forbidden' | 'expired' | 'error' }
  | { kind: 'ready'; warehouses: AccountWarehouse[] };
const ERROR = 'text-sm text-(--status-risk-text)';

export function useConnectWarehouse(
  token: string | null,
  shopId: string,
  locked: boolean,
  clearToken: () => void
) {
  const [view, setView] = useState<WarehouseView>({ kind: 'idle' });
  const alive = useRef(true);
  const button = useRef<HTMLButtonElement>(null);
  const feedback = useRef<HTMLParagraphElement>(null);
  const select = useRef<HTMLSelectElement>(null);
  const moveFocus = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    if (!moveFocus.current) return;
    moveFocus.current = false;
    (select.current ?? feedback.current)?.focus();
  }, [view]);

  const load = async () => {
    if (locked || view.kind === 'loading' || view.kind === 'expired') return;
    setView({ kind: 'loading' });
    const result = await listAccountWarehouses(token, shopId);
    if (!alive.current) return;
    moveFocus.current = document.activeElement === button.current;
    if (result.ok) return setView({ kind: 'ready', warehouses: result.data });
    if (result.kind === 'expired') clearToken();
    setView({
      kind: result.kind === 'expired' || result.kind === 'forbidden' ? result.kind : 'error',
    });
  };

  return { view, button, feedback, select, load };
}

export function ConnectWarehouse({
  support,
  state,
  locked,
  shopName,
  warehouseId,
  error,
  onChange,
  onSignIn,
}: {
  support?: boolean;
  state: ReturnType<typeof useConnectWarehouse>;
  locked: boolean;
  shopName: string;
  warehouseId: string;
  error?: string;
  onChange: (id: string) => void;
  onSignIn: () => void;
}) {
  const { view, button, feedback, select, load } = state;
  const warehouses = view.kind === 'ready' ? view.warehouses : [];
  const selected = warehouses.find((warehouse) => warehouse.id === warehouseId);

  return (
    <>
      {view.kind === 'expired' && (
        <div className="space-y-2">
          <p ref={feedback} tabIndex={-1} role="alert" className={ERROR}>
            Phiên đăng nhập đã hết hạn.
          </p>
          <Link href="/" className="btn-secondary min-h-11" onClick={onSignIn}>
            Đăng nhập lại
          </Link>
        </div>
      )}
      <dl className="min-w-0 rounded-lg border border-border bg-(--bg-stripe) px-3 py-2 text-sm">
        <dt className="text-xs font-semibold text-(--text-secondary)">Phạm vi</dt>
        <dd className="flex flex-wrap items-center gap-x-3">
          <span className="min-w-0 font-semibold wrap-anywhere">
            {selected
              ? `Kho: ${selected.name}`
              : shopName
                ? `Toàn cửa hàng: ${shopName}`
                : 'Toàn cửa hàng'}
          </span>
          {!support &&
            (view.kind === 'idle' || view.kind === 'loading' || view.kind === 'error') && (
              <Button
                ref={button}
                type="button"
                variant="link"
                className="min-h-11 whitespace-normal px-0 text-left underline-offset-4 hover:underline aria-disabled:opacity-60"
                aria-disabled={locked || view.kind === 'loading'}
                onClick={load}
              >
                {view.kind === 'error' ? 'Thử tải lại danh sách kho' : 'Chọn kho'}
              </Button>
            )}
        </dd>
      </dl>
      {view.kind === 'error' && (
        <p role="status" className={ERROR}>
          Chưa tải được danh sách kho.
        </p>
      )}
      {view.kind === 'loading' && <p role="status">Đang tải danh sách kho…</p>}
      {view.kind === 'forbidden' && (
        <p ref={feedback} tabIndex={-1} role="status" className={ERROR}>
          Bạn không có quyền xem danh sách kho.
        </p>
      )}
      {view.kind === 'ready' && warehouses.length === 0 && (
        <p ref={feedback} tabIndex={-1} role="status">
          Không có kho nào trong phạm vi của bạn.
        </p>
      )}
      {warehouses.length > 0 && (
        <div className="min-w-0 space-y-1">
          <label htmlFor="car-acc-warehouse_id" className="block text-sm font-semibold">
            Phạm vi kết nối
          </label>
          <select
            ref={select}
            id="car-acc-warehouse_id"
            className="modern-input min-h-11"
            value={warehouseId}
            disabled={locked}
            aria-invalid={Boolean(error)}
            aria-describedby={error ? 'car-acc-warehouse_id-error' : undefined}
            onChange={(event) => onChange(event.target.value)}
          >
            <option value="">Toàn cửa hàng</option>
            {warehouses.map(({ id, name, code }) => (
              <option key={id} value={id}>
                {name} ({code})
              </option>
            ))}
          </select>
          {error && (
            <p id="car-acc-warehouse_id-error" className={ERROR}>
              {error}
            </p>
          )}
        </div>
      )}
    </>
  );
}
