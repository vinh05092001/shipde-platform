'use client';

import Link from 'next/link';
import React, { useEffect, useRef, useState } from 'react';
import { useDialogFocus } from '../catalog/useDialogFocus';
import {
  connectAccount,
  listAccountWarehouses,
  newIdempotencyKey,
  type AccountWarehouse,
  type Failure,
} from './api';
import {
  EMPTY_DRAFT,
  connectBody,
  failureText,
  validateDraft,
  type ConnectDraft,
  type FieldErrors,
} from './form';

interface Props {
  shopId: string;
  shopName: string;
  token: string | null;
  onAccepted: (alias: string) => void;
  /** `unsure` is true when a sent request may have been committed without acknowledgement. */
  onDismiss: (unsure: boolean) => void;
  /** A request still in flight when the dialog closed has settled; its result is not shown. */
  onOrphanSettled: () => void;
  /** Leaves for the catalog; `unsure` as for onDismiss. */
  onOpenCatalog: (unsure: boolean) => void;
  /** Clears the local session before the sign-in link navigates. */
  onSignIn: () => void;
}

/** One submitted command: the key, the body sent and the draft it was built from, all frozen. */
interface Command {
  key: string;
  draft: ConnectDraft;
  body: object;
}

const LABEL = 'block text-sm font-semibold text-(--text-primary)';
const ERROR = 'text-sm text-(--status-risk-text)';

type WarehouseView =
  | { kind: 'idle' | 'loading' | 'forbidden' | 'expired' | 'error' }
  | { kind: 'ready'; warehouses: AccountWarehouse[] };

/** FEAT-CAR-02 Slice B: connect a GHN account for the shop or one warehouse. */
export function ConnectAccountDialog(props: Props) {
  const { shopId, shopName, token, onAccepted, onDismiss, onOrphanSettled } = props;
  // The credential lives only in this component's memory; unmounting discards it.
  const [draft, setDraft] = useState<ConnectDraft>(EMPTY_DRAFT);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [failure, setFailure] = useState<(Failure & { afterUnknown: boolean }) | null>(null);
  const [sending, setSending] = useState(false);
  const [warehouseView, setWarehouseView] = useState<WarehouseView>({ kind: 'idle' });
  // B4: kept only while the outcome is unknown; a retry replays exactly this command.
  const [pending, setPending] = useState<Command | null>(null);
  // Once an outcome was unknown, an account may exist even if a later attempt is rejected.
  const [uncertain, setUncertain] = useState(false);
  const alive = useRef(true);
  const warehouseButton = useRef<HTMLButtonElement>(null);
  const moveWarehouseFocus = useRef(false);
  const warehouseFeedback = useRef<HTMLParagraphElement>(null);
  const warehouseSelect = useRef<HTMLSelectElement>(null);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const locked = sending || pending !== null || warehouseView.kind === 'expired';
  const dismiss = () => onDismiss(sending || uncertain);
  const dialogRef = useDialogFocus(true, dismiss);

  useEffect(() => {
    if (!moveWarehouseFocus.current) return;
    moveWarehouseFocus.current = false;
    (warehouseSelect.current ?? warehouseFeedback.current)?.focus();
  }, [warehouseView]);

  const loadWarehouses = async () => {
    if (locked || warehouseView.kind === 'loading') return;
    setWarehouseView({ kind: 'loading' });
    const result = await listAccountWarehouses(token, shopId);
    if (!alive.current) return;
    moveWarehouseFocus.current = document.activeElement === warehouseButton.current;
    if (result.ok) {
      setWarehouseView({ kind: 'ready', warehouses: result.data });
      return;
    }
    if (result.kind === 'expired') setDraft((current) => ({ ...current, token: '' }));
    setWarehouseView({
      kind: result.kind === 'expired' || result.kind === 'forbidden' ? result.kind : 'error',
    });
  };

  const set = (field: keyof ConnectDraft, value: string) => {
    if (locked) return;
    setDraft((d) => ({ ...d, [field]: value }));
    setErrors((e) => ({ ...e, [field]: undefined }));
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (sending || warehouseView.kind === 'loading' || warehouseView.kind === 'expired') return;
    const replaying = pending !== null;
    let command = pending;
    if (!command) {
      const local = validateDraft(draft);
      if (Object.keys(local).length) {
        setErrors(local);
        setFailure(null);
        document.getElementById(`car-acc-${Object.keys(local)[0]}`)?.focus();
        return;
      }
      command = { key: newIdempotencyKey(), draft, body: connectBody(draft, shopId) };
    }
    setPending(command);
    setSending(true);
    const result = await connectAccount(token, command.key, command.body);
    // Dismissed meanwhile: this attempt belongs to no dialog; only refresh what the server holds.
    if (!alive.current) return onOrphanSettled();
    setSending(false);
    if (result.ok) return onAccepted(command.draft.alias.trim());
    if (result.kind === 'unknown') {
      setUncertain(true);
      setDraft(command.draft);
      setErrors({});
      setFailure({ ...result, afterUnknown: false });
      return;
    }
    setPending(null);
    if (result.kind === 'forbidden' || result.kind === 'expired' || result.kind === 'mfa_required')
      setDraft((d) => ({ ...d, token: '' }));
    setErrors(
      result.kind === 'invalid'
        ? result.fields
        : result.kind === 'alias_conflict'
          ? { alias: 'Tên gợi nhớ này đã được dùng. Chọn tên khác.' }
          : {}
    );
    // Uncertainty lasts for this dialog: no later rejection can prove nothing was saved.
    setFailure({ ...result, afterUnknown: uncertain || replaying });
  };

  const field = (name: keyof ConnectDraft, label: string, input: React.ReactNode) => (
    <div className="space-y-1">
      <label htmlFor={`car-acc-${name}`} className={LABEL}>
        {label}
      </label>
      {input}
      {errors[name] && (
        <p id={`car-acc-${name}-error`} className={ERROR}>
          {errors[name]}
        </p>
      )}
    </div>
  );
  const inputProps = (name: keyof ConnectDraft) => ({
    id: `car-acc-${name}`,
    value: draft[name],
    readOnly: locked,
    onChange: (e: React.ChangeEvent<HTMLInputElement>) => set(name, e.target.value),
    'aria-invalid': Boolean(errors[name]),
    'aria-describedby': errors[name] ? `car-acc-${name}-error` : undefined,
    className: 'modern-input',
  });
  const warehouses = warehouseView.kind === 'ready' ? warehouseView.warehouses : [];
  const selectedWarehouse = warehouses.find((warehouse) => warehouse.id === draft.warehouse_id);

  return (
    <div
      ref={dialogRef}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-labelledby="connect-account-title"
      className="fixed inset-0 z-50 bg-(--text-primary)/50 flex items-center justify-center p-4"
      data-testid="connect-account-dialog"
    >
      <form
        noValidate
        onSubmit={submit}
        className="bg-(--bg-card) text-(--text-primary) rounded-xl w-full max-w-lg max-h-full overflow-y-auto border border-(--border-subtle) p-5 space-y-4"
      >
        <div className="flex items-start justify-between gap-3">
          <h2 id="connect-account-title" className="text-base font-bold">
            Kết nối tài khoản GHN
          </h2>
          <button type="button" className="btn-secondary" onClick={dismiss}>
            Đóng
          </button>
        </div>
        <dl className="grid grid-cols-3 gap-x-4 gap-y-1 text-sm text-(--text-secondary)">
          <dt className="font-semibold">Hãng</dt>
          <dd className="col-span-2">Giao Hàng Nhanh (GHN)</dd>
          <dt className="font-semibold">Phạm vi</dt>
          <dd className="col-span-2 break-words">
            {selectedWarehouse ? `Kho: ${selectedWarehouse.name}` : `Toàn cửa hàng: ${shopName}`}
          </dd>
        </dl>
        <div className="space-y-2">
          {(['idle', 'loading', 'error'] as const).some((kind) => kind === warehouseView.kind) && (
            <button
              ref={warehouseButton}
              type="button"
              className="btn-secondary"
              aria-disabled={locked || warehouseView.kind === 'loading'}
              onClick={loadWarehouses}
            >
              {warehouseView.kind === 'error' ? 'Thử tải lại danh sách kho' : 'Chọn kho'}
            </button>
          )}
          {warehouseView.kind === 'error' && (
            <p role="status" className={ERROR}>
              Chưa tải được danh sách kho.
            </p>
          )}
          {warehouseView.kind === 'loading' && (
            <p role="status" className="text-sm text-(--text-secondary)">
              Đang tải danh sách kho…
            </p>
          )}
          {warehouseView.kind === 'forbidden' && (
            <p ref={warehouseFeedback} tabIndex={-1} role="status" className={ERROR}>
              Bạn không có quyền xem danh sách kho.
            </p>
          )}
          {warehouseView.kind === 'expired' && (
            <div className="space-y-2">
              <p ref={warehouseFeedback} tabIndex={-1} role="alert" className={ERROR}>
                Phiên đăng nhập đã hết hạn.
              </p>
              <Link href="/" className="btn-secondary" onClick={props.onSignIn}>
                Đăng nhập lại
              </Link>
            </div>
          )}
          {warehouseView.kind === 'ready' && warehouses.length === 0 && (
            <p
              ref={warehouseFeedback}
              tabIndex={-1}
              role="status"
              className="text-sm text-(--text-secondary)"
            >
              Không có kho nào trong phạm vi của bạn.
            </p>
          )}
          {warehouses.length > 0 &&
            field(
              'warehouse_id',
              'Phạm vi kết nối',
              <select
                ref={warehouseSelect}
                id="car-acc-warehouse_id"
                className="modern-input"
                value={draft.warehouse_id ?? ''}
                disabled={locked}
                aria-invalid={Boolean(errors.warehouse_id)}
                aria-describedby={errors.warehouse_id ? 'car-acc-warehouse_id-error' : undefined}
                onChange={(event) => set('warehouse_id', event.target.value)}
              >
                <option value="">Toàn cửa hàng</option>
                {warehouses.map((warehouse) => (
                  <option key={warehouse.id} value={warehouse.id}>
                    {warehouse.name} ({warehouse.code})
                  </option>
                ))}
              </select>
            )}
        </div>
        <button
          type="button"
          className="btn-secondary"
          onClick={() => props.onOpenCatalog(sending || uncertain)}
        >
          Xem GHN trong danh mục
        </button>
        {field('alias', 'Tên gợi nhớ', <input {...inputProps('alias')} maxLength={128} />)}
        <fieldset
          className="space-y-1"
          aria-describedby={`car-acc-profile-help${errors.permission_profile ? ' car-acc-permission_profile-error' : ''}`}
        >
          <legend className={LABEL}>Quyền tài khoản</legend>
          {(['OBSERVE', 'ACTION'] as const).map((profile) => (
            <label key={profile} className="flex items-center gap-2 text-sm min-h-10">
              <input
                type="radio"
                name="permission_profile"
                checked={draft.permission_profile === profile}
                disabled={locked && draft.permission_profile !== profile}
                onChange={() => set('permission_profile', profile)}
              />
              {profile === 'OBSERVE' ? 'Chỉ theo dõi (OBSERVE)' : 'Cho phép thao tác (ACTION)'}
            </label>
          ))}
          <p id="car-acc-profile-help" className="text-sm text-(--text-secondary)">
            {draft.permission_profile === 'ACTION'
              ? 'Cần quyền cấp phép và xác thực hai yếu tố gần đây. ShipDe chỉ có thể tạo, cập nhật hoặc huỷ vận đơn sau khi kết nối được xác minh và hãng hỗ trợ thao tác.'
              : 'ShipDe chỉ đọc dữ liệu và không gửi lệnh vận đơn qua tài khoản này.'}
          </p>
          {errors.permission_profile && (
            <p id="car-acc-permission_profile-error" className={ERROR}>
              {errors.permission_profile}
            </p>
          )}
        </fieldset>
        <fieldset
          className="space-y-1"
          aria-describedby={errors.environment ? 'car-acc-environment-error' : undefined}
        >
          <legend className={LABEL}>Môi trường</legend>
          {(['sandbox', 'production'] as const).map((env, i) => (
            <label key={env} className="flex items-center gap-2 text-sm min-h-10">
              <input
                type="radio"
                name="environment"
                id={i === 0 ? 'car-acc-environment' : undefined}
                checked={draft.environment === env}
                disabled={locked && draft.environment !== env}
                onChange={() => set('environment', env)}
              />
              {env === 'sandbox' ? 'Thử nghiệm (sandbox)' : 'Thật (production)'}
            </label>
          ))}
          {errors.environment && (
            <p id="car-acc-environment-error" className={ERROR}>
              {errors.environment}
            </p>
          )}
        </fieldset>
        {field(
          'external_account_ref',
          'Mã cửa hàng GHN (Shop ID)',
          <input {...inputProps('external_account_ref')} inputMode="numeric" />
        )}
        {field(
          'token',
          'API token GHN',
          <input {...inputProps('token')} type="password" autoComplete="off" spellCheck={false} />
        )}
        <p className="text-sm text-(--text-muted)">
          Token chỉ được gửi tới máy chủ để lưu mã hoá; trình duyệt không lưu lại. Sau khi gửi, tài
          khoản ở trạng thái chờ kiểm tra và chưa được xác minh.
        </p>
        {failure && (
          <div
            role="alert"
            className="p-3 border border-(--status-risk-border) bg-(--status-risk-bg) rounded-lg text-sm space-y-1"
          >
            <p className="text-(--status-risk-text)">
              {failureText(failure.kind, failure.afterUnknown)}
            </p>
            {failure.kind === 'invalid' && failure.other && (
              <p className="text-(--status-risk-text)">
                Yêu cầu có dữ liệu không hợp lệ ngoài các trường trên.
              </p>
            )}
            {failure.correlationId && (
              <p className="text-(--text-secondary)">
                Mã tra cứu: <span className="font-mono">{failure.correlationId}</span>
              </p>
            )}
            {(failure.kind === 'expired' || failure.kind === 'mfa_required') && (
              <Link href="/" className="btn-secondary" onClick={props.onSignIn}>
                Đăng nhập lại
              </Link>
            )}
          </div>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className="btn-secondary" onClick={dismiss}>
            Huỷ
          </button>
          <button
            type="submit"
            className="btn-primary"
            disabled={
              sending || warehouseView.kind === 'loading' || warehouseView.kind === 'expired'
            }
            aria-busy={sending}
          >
            {sending ? 'Đang gửi…' : pending ? 'Gửi lại yêu cầu' : 'Kết nối'}
          </button>
        </div>
      </form>
    </div>
  );
}
