'use client';

import React, { useEffect, useRef, useState } from 'react';
import type { ShopProfile, SourceOrder } from '@shipde/contracts';
import { Banknote, Package, Save, UserRound } from 'lucide-react';
import { SectionCard } from '@/components/ui/SectionCard';
import {
  createSourceOrder,
  newRequestId,
  requestError,
  type OrderRequestError,
  type WarehouseOption,
} from './api';
import { Sheet } from '@/components/ui/sheet';
import {
  AddressNormalizeField,
  EMPTY_DRAFT,
  type AddressDraft,
  type AddressResolution,
} from '../../addresses';
import { Field, Section, TextField } from './fields';
import {
  buildInput,
  COD,
  emptyItem,
  FEE_PAYER_LABELS,
  formatVnd,
  whole,
  initialValues,
  pickSenderWarehouse,
  PARCEL,
  RECIPIENT,
  type DraftValues,
  type FieldErrors,
  type ItemDraft,
  type TextSpec,
} from './form-model';
import { ItemsFieldset } from './ItemsFieldset';
import { useLeaveGuard } from './leave-guard';
import { SubmitFeedback } from './SubmitFeedback';
import { previewOrderAddress } from './preview-order-address';

interface Props {
  warehouses: WarehouseOption[];
  /** The user's profile default warehouse; used only when it is one of `warehouses`. */
  preferredWarehouseId?: string | null;
  defaultFeePayer?: ShopProfile['default_fee_payer'] | null;
  onCreated: (order: SourceOrder) => void;
}

/** The partial-dimensions rule (`parcels[0]`) is shown once and linked from all three inputs. */
const DIMS_MESSAGE_ID = 'so-parcels-0-dimensions';
const DIMENSION_PATHS = new Set(PARCEL.slice(2).map((spec) => spec.path));

/** Server rejections that belong to one input rather than to the whole form. */
function fieldErrorsFor(error: OrderRequestError): FieldErrors {
  if (error.code === 'DUPLICATE_ORDER_CODE')
    return { source_order_code: 'Mã đơn đã tồn tại trong cửa hàng. Dùng mã khác.' };
  if (error.code === 'SCOPE_FORBIDDEN')
    return { warehouse_id: 'Bạn không được tạo đơn cho kho này.' };
  return { ...error.fields };
}

/** SCR-ORD-02. Saves one manual order; a retry of the same content reuses its Idempotency-Key. */
export function SourceOrderForm({
  warehouses,
  preferredWarehouseId,
  defaultFeePayer,
  onCreated,
}: Props) {
  const fallback = pickSenderWarehouse(warehouses, preferredWarehouseId);
  const [values, setValues] = useState<DraftValues>(() =>
    initialValues(fallback?.id ?? '', defaultFeePayer)
  );
  const [items, setItems] = useState<ItemDraft[]>(() => [emptyItem()]);
  const [address, setAddress] = useState<{ draft: AddressDraft; resolution: AddressResolution }>({
    draft: EMPTY_DRAFT,
    resolution: { status: 'UNCHECKED' },
  });
  const [pickerKey, setPickerKey] = useState(0);
  const [checkingAddress, setCheckingAddress] = useState(false);
  const [recheck, setRecheck] = useState<string | null>(null);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [failure, setFailure] = useState<OrderRequestError | null>(null);
  const [saving, setSaving] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  const focusPending = useRef(false);
  useEffect(() => {
    if (!focusPending.current || saving) return;
    focusPending.current = false;
    formRef.current
      ?.querySelector<HTMLElement>('[aria-invalid="true"], [data-focus-error]')
      ?.focus();
  }, [errors, saving]);
  const draftSnapshot = JSON.stringify([values, items, address.draft]);
  const [pristine] = useState(draftSnapshot);
  const leave = useLeaveGuard(draftSnapshot !== pristine);
  // One key per distinct body: an unchanged resubmit after an unknown outcome cannot double-create.
  const attempt = useRef<{ body: string; key: string } | null>(null);

  const value = (path: string) => (Object.hasOwn(values, path) ? values[path] : '');
  const set = (path: string) => (next: string) =>
    setValues((current) => ({ ...current, [path]: next }));
  const text = ({ wide, ...spec }: TextSpec) => (
    <TextField
      key={spec.path}
      {...spec}
      className={wide ? 'sm:col-span-2' : ''}
      value={value(spec.path)}
      error={errors[spec.path]}
      groupError={
        DIMENSION_PATHS.has(spec.path)
          ? { id: DIMS_MESSAGE_ID, active: !!errors['parcels[0]'] }
          : undefined
      }
      onChange={set(spec.path)}
    />
  );
  const select = (path: string, label: string, options: [string, string][], empty: string) => (
    <Field path={path} label={label} error={errors[path]}>
      {(control) => (
        <select
          {...control}
          className="modern-input"
          value={value(path)}
          onChange={(event) => set(path)(event.target.value)}
        >
          <option value="">{empty}</option>
          {options.map(([id, name]) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
      )}
    </Field>
  );

  const addressChanged = (resolution: AddressResolution, draft: AddressDraft) => {
    setAddress({ resolution, draft });
    if (
      draft === address.draft &&
      resolution.status !== 'CONFIRMED' &&
      resolution.status !== 'NOT_FOUND'
    )
      return;
    setRecheck(null);
    setErrors((current) => {
      if (!current['address.canonical']) return current;
      const next = { ...current };
      delete next['address.canonical'];
      return next;
    });
  };

  const itemCount = items.filter((item) => item.name.trim()).length;
  const cod = whole(value('expected_cod_vnd'));

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (saving || checkingAddress) return;
    const built = buildInput(values, items, address);
    focusPending.current = !built.input || !!recheck;
    setErrors(recheck ? { ...built.errors, 'address.canonical': recheck } : built.errors);
    setFailure(null);
    if (!built.input || recheck) return;
    const body = JSON.stringify(built.input);
    if (attempt.current?.body !== body) attempt.current = { body, key: newRequestId() };
    setSaving(true);
    try {
      onCreated(await createSourceOrder(built.input, attempt.current.key));
    } catch (caught) {
      const error = requestError(caught);
      // The key named another body: the next save must send a fresh one.
      if (error.code === 'IDEMPOTENCY_CONFLICT') attempt.current = null;
      if (error.fields['address.canonical']) {
        setRecheck(error.fields['address.canonical']);
        // Discard a rejected reference version and its candidates, keeping the typed address.
        if (address.resolution.status === 'CONFIRMED') setPickerKey((key) => key + 1);
      }
      focusPending.current = true;
      setErrors(fieldErrorsFor(error));
      setFailure(error);
    } finally {
      setSaving(false);
    }
  };

  return (
    <form
      ref={formRef}
      noValidate
      onSubmit={submit}
      aria-label="Tạo đơn nguồn thủ công"
      className="grid min-w-0 max-w-4xl gap-4"
    >
      {/* Locked while saving, so returned field errors always describe the inputs that were sent. */}
      <fieldset disabled={saving} className="m-0 min-w-0 space-y-4 border-0 p-0">
        <Section title="1 · Người nhận" icon={UserRound}>
          {text({
            path: 'source_order_code',
            label: 'Mã đơn nguồn',
          })}
          {select(
            'warehouse_id',
            'Kho gửi',
            warehouses.map((w) => [w.id, `${w.code} · ${w.name}`]),
            'Chọn kho gửi'
          )}

          {RECIPIENT.map(text)}
          <div className="min-w-0 sm:col-span-2">
            <AddressNormalizeField
              key={pickerKey}
              idPrefix="recipient"
              legend="Địa chỉ nhận"
              initialDraft={address.draft}
              requireAllLevels
              preview={previewOrderAddress}
              onCheckingChange={setCheckingAddress}
              saveErrors={{
                province: errors['address.province'],
                district: errors['address.district'],
                ward: errors['address.ward'],
              }}
              onResolutionChange={addressChanged}
            />
            {errors['address.canonical'] && (
              <p
                tabIndex={-1}
                data-focus-error
                role="alert"
                className="mt-2 text-sm text-(--status-risk-text)"
              >
                {errors['address.canonical']}
              </p>
            )}
          </div>
        </Section>
        <Section title="2 · Kiện hàng" icon={Package}>
          {PARCEL.map(text)}
          <p
            id={DIMS_MESSAGE_ID}
            className={`text-xs sm:col-span-2 ${errors['parcels[0]'] ? 'text-(--status-risk-text)' : 'text-(--text-muted)'}`}
          >
            {errors['parcels[0]'] ?? null}
          </p>
        </Section>
        <SectionCard>
          <ItemsFieldset
            items={items}
            errors={errors}
            onChange={(next) => {
              // Line numbers shift on add or remove, so item errors no longer point at the right row.
              if (next.length !== items.length)
                setErrors((current) =>
                  Object.fromEntries(
                    Object.entries(current).filter(([k]) => !k.startsWith('items'))
                  )
                );
              setItems(next);
            }}
          />
          <label className="flex items-start gap-2 pb-2 text-sm">
            <input
              type="checkbox"
              checked={value('prohibited_goods_acknowledged') === 'true'}
              aria-invalid={!!errors.prohibited_goods_acknowledged}
              aria-describedby={errors.prohibited_goods_acknowledged ? 'goods-error' : undefined}
              onChange={(event) =>
                set('prohibited_goods_acknowledged')(event.target.checked ? 'true' : '')
              }
            />
            Tôi xác nhận hàng gửi không thuộc danh mục hàng cấm.
          </label>
          {errors.prohibited_goods_acknowledged && (
            <p id="goods-error" className="pb-3 text-sm text-(--status-risk-text)">
              {errors.prohibited_goods_acknowledged}
            </p>
          )}
        </SectionCard>
        <Section title="3 · COD" icon={Banknote}>
          {text(COD)}
          {select('fee_payer', 'Bên trả phí', Object.entries(FEE_PAYER_LABELS), 'Chọn bên trả phí')}
          <Field className="sm:col-span-2" path="note" label="Ghi chú" error={errors.note}>
            {(control) => (
              <textarea
                {...control}
                rows={3}
                className="modern-input"
                value={value('note')}
                onChange={(event) => set('note')(event.target.value)}
              />
            )}
          </Field>
        </Section>
      </fieldset>
      <SubmitFeedback failure={failure} errors={errors} />
      <SectionCard title="4 · Gửi" icon={Save}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <p data-testid="order-summary" className="break-words text-sm text-(--text-secondary)">
              {value('source_order_code') || 'Đơn mới'} · {itemCount} mặt hàng · COD{' '}
              {cod === null ? '—' : formatVnd(cod)}
            </p>
          </div>
          <button
            type="submit"
            className="btn-primary"
            disabled={saving || checkingAddress}
            aria-busy={saving}
          >
            {saving ? 'Đang lưu…' : 'Lưu đơn'}
          </button>
        </div>
      </SectionCard>
      <Sheet open={!!leave.destination} title="Đơn chưa được lưu" onOpenChange={leave.stay}>
        <div className="space-y-4 p-4">
          <p>Rời trang sẽ mất nội dung đơn đã nhập.</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" className="btn-secondary" onClick={leave.stay}>
              Tiếp tục nhập
            </button>
            <button type="button" className="btn-primary" onClick={leave.go}>
              Rời trang
            </button>
          </div>
        </div>
      </Sheet>
    </form>
  );
}
