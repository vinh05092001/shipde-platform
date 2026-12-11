'use client';

import { X } from 'lucide-react';
import Link from 'next/link';
import React, { useEffect, useRef, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { DialogBody, DialogFooter, DialogHeader } from '@/components/ui/dialog';
import { useDialogFocus } from '../catalog/useDialogFocus';
import {
  connectAccount,
  listAccountWarehouses,
  newIdempotencyKey,
  type AccountWarehouse,
  type Failure,
} from './api';
import { ConnectAccountChoices } from './ConnectAccountChoices';
import {
  EMPTY_DRAFT,
  connectBody,
  failureText,
  validateDraft,
  type ConnectDraft,
  type FieldErrors,
} from './form';
import { TechnicalReference } from './TechnicalReference';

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
  const bodyRef = useRef<HTMLDivElement>(null);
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

  useEffect(() => {
    if (failure && bodyRef.current) bodyRef.current.scrollTop = 0;
  }, [failure]);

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
    <div className="min-w-0 space-y-1">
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
      aria-describedby="connect-account-description"
      className="fixed inset-0 z-50 flex items-center justify-center bg-(--text-primary)/70 p-3 sm:p-4"
      data-testid="connect-account-dialog"
    >
      <form
        noValidate
        onSubmit={submit}
        className="flex max-h-full w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-border bg-card text-card-foreground shadow-popover"
      >
        <DialogHeader className="relative shrink-0 gap-1.5 px-4 pr-14 sm:px-6 sm:pr-16">
          <Badge tone="brand" className="self-start">
            GHN
          </Badge>
          <h2 id="connect-account-title" className="text-lg font-bold leading-tight">
            Kết nối tài khoản GHN
          </h2>
          <p id="connect-account-description" className="text-sm text-(--text-secondary)">
            Thiết lập phạm vi và quyền sử dụng tài khoản GHN trên ShipDe.
          </p>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="absolute top-3 right-3"
            aria-label="Đóng"
            title="Đóng"
            onClick={dismiss}
          >
            <X aria-hidden="true" />
          </Button>
        </DialogHeader>
        <DialogBody ref={bodyRef} className="space-y-3 overscroll-contain px-4 sm:px-6">
          {failure && (
            <div
              role="alert"
              className="space-y-1 rounded-lg border border-(--status-risk-border) bg-(--status-risk-bg) p-3 text-sm"
            >
              <p className="text-(--status-risk-text)">
                {failureText(failure.kind, failure.afterUnknown)}
              </p>
              {failure.kind === 'invalid' && failure.other && (
                <p className="text-(--status-risk-text)">
                  Yêu cầu có dữ liệu không hợp lệ ngoài các trường trên.
                </p>
              )}
              <TechnicalReference key={failure.correlationId} id={failure.correlationId} />
              {(failure.kind === 'expired' || failure.kind === 'mfa_required') && (
                <Link href="/" className="btn-secondary" onClick={props.onSignIn}>
                  Đăng nhập lại
                </Link>
              )}
            </div>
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
          <dl className="grid gap-2 text-sm sm:grid-cols-[1.3fr_1fr]">
            <div className="min-w-0 rounded-lg border border-border bg-(--bg-stripe) px-3 py-2">
              <dt className="text-xs font-semibold text-(--text-secondary)">Phạm vi</dt>
              <dd className="flex flex-wrap items-center gap-x-3">
                <span className="min-w-0 font-semibold wrap-anywhere">
                  {selectedWarehouse
                    ? `Kho: ${selectedWarehouse.name}`
                    : `Toàn cửa hàng: ${shopName}`}
                </span>
                {(['idle', 'loading', 'error'] as const).some(
                  (kind) => kind === warehouseView.kind
                ) && (
                  <Button
                    ref={warehouseButton}
                    type="button"
                    variant="link"
                    className="min-h-11 whitespace-normal px-0 sm:min-h-8 text-left underline-offset-4 hover:underline aria-disabled:opacity-60"
                    aria-disabled={locked || warehouseView.kind === 'loading'}
                    onClick={loadWarehouses}
                  >
                    {warehouseView.kind === 'error' ? 'Thử tải lại danh sách kho' : 'Chọn kho'}
                  </Button>
                )}
              </dd>
            </div>
            <div className="min-w-0 rounded-lg border border-border bg-(--bg-stripe) px-3 py-2">
              <dt className="text-xs font-semibold text-(--text-secondary)">Hãng</dt>
              <dd className="flex flex-wrap items-center gap-x-3">
                <span className="font-semibold">Giao Hàng Nhanh (GHN)</span>
                <Button
                  type="button"
                  variant="link"
                  className="min-h-11 whitespace-normal px-0 sm:min-h-8 text-left underline-offset-4 hover:underline"
                  onClick={() => props.onOpenCatalog(sending || uncertain)}
                >
                  Xem GHN trong danh mục
                </Button>
              </dd>
            </div>
          </dl>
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
          {field('alias', 'Tên gợi nhớ', <input {...inputProps('alias')} maxLength={128} />)}
          <ConnectAccountChoices draft={draft} errors={errors} locked={locked} onChange={set} />
          <div className="grid gap-3 sm:grid-cols-2">
            {field(
              'external_account_ref',
              'Mã cửa hàng GHN',
              <input {...inputProps('external_account_ref')} inputMode="numeric" />
            )}
            {field(
              'token',
              'API token GHN',
              <input
                {...inputProps('token')}
                type="password"
                autoComplete="off"
                spellCheck={false}
              />
            )}
          </div>
          <p className="text-sm text-(--text-muted)">
            Token được mã hoá trên máy chủ, không lưu trên trình duyệt. Tài khoản chờ xác minh.
          </p>
        </DialogBody>
        <DialogFooter className="shrink-0 flex-row flex-wrap justify-end px-4 sm:px-6">
          <Button type="button" variant="secondary" onClick={dismiss}>
            Huỷ
          </Button>
          <Button
            type="submit"
            disabled={
              sending || warehouseView.kind === 'loading' || warehouseView.kind === 'expired'
            }
            aria-busy={sending}
          >
            {sending ? 'Đang gửi…' : pending ? 'Gửi lại yêu cầu' : 'Kết nối'}
          </Button>
        </DialogFooter>
      </form>
    </div>
  );
}
