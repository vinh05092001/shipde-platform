'use client';

import React, { useRef, useState } from 'react';
import type { SourceOrder } from '@shipde/contracts';
import {
  createSourceOrder,
  requestError,
  type OrderRequestError,
  type WarehouseOption,
} from './api';
import { Field, Section, TextField } from './fields';
import {
  buildInput,
  COD,
  emptyItem,
  FEE_PAYER_LABELS,
  initialValues,
  PARCEL,
  RECIPIENT,
  type DraftValues,
  type FieldErrors,
  type ItemDraft,
  type TextSpec,
} from './form-model';
import { ItemsFieldset } from './ItemsFieldset';
import { SubmitFeedback } from './SubmitFeedback';

interface Props {
  warehouses: WarehouseOption[];
  onCreated: (order: SourceOrder) => void;
}

/** 32 hex characters from the CSPRNG; `randomUUID` would need a secure context. */
function newKey(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
    b.toString(16).padStart(2, '0')
  ).join('');
}

/** Server rejections that belong to one input rather than to the whole form. */
function fieldErrorsFor(error: OrderRequestError): FieldErrors {
  if (error.code === 'DUPLICATE_ORDER_CODE')
    return { source_order_code: 'Mã đơn đã tồn tại trong cửa hàng. Dùng mã khác.' };
  if (error.code === 'SCOPE_FORBIDDEN')
    return { warehouse_id: 'Bạn không được tạo đơn cho kho này.' };
  return { ...error.fields };
}

/** SCR-ORD-02. Saves one manual order; a retry of the same content reuses its Idempotency-Key. */
export function SourceOrderForm({ warehouses, onCreated }: Props) {
  const fallback = warehouses.find((w) => w.is_default) ?? warehouses[0];
  const [values, setValues] = useState<DraftValues>(() => initialValues(fallback?.id ?? ''));
  const [items, setItems] = useState<ItemDraft[]>(() => [emptyItem()]);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [failure, setFailure] = useState<OrderRequestError | null>(null);
  const [saving, setSaving] = useState(false);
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

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (saving) return;
    const built = buildInput(values, items);
    setErrors(built.errors);
    setFailure(null);
    if (!built.input) return;
    const body = JSON.stringify(built.input);
    if (attempt.current?.body !== body) attempt.current = { body, key: newKey() };
    setSaving(true);
    try {
      onCreated(await createSourceOrder(built.input, attempt.current.key));
    } catch (caught) {
      const error = requestError(caught);
      // The key named another body: the next save must send a fresh one.
      if (error.code === 'IDEMPOTENCY_CONFLICT') attempt.current = null;
      setErrors(fieldErrorsFor(error));
      setFailure(error);
    } finally {
      setSaving(false);
    }
  };

  return (
    <form noValidate onSubmit={submit} aria-label="Tạo đơn nguồn thủ công" className="max-w-4xl">
      <Section title="Nguồn đơn">
        {text({
          path: 'source_order_code',
          label: 'Mã đơn nguồn',
          hint: 'Nguồn: nhập tay. Mã là duy nhất trong cửa hàng.',
        })}
        {select(
          'warehouse_id',
          'Kho gửi',
          warehouses.map((w) => [w.id, `${w.code} · ${w.name}`]),
          'Chọn kho gửi'
        )}
      </Section>
      <Section title="Người nhận và địa chỉ">{RECIPIENT.map(text)}</Section>
      <ItemsFieldset
        items={items}
        errors={errors}
        onChange={(next) => {
          // Line numbers shift on add or remove, so item errors no longer point at the right row.
          if (next.length !== items.length)
            setErrors((current) =>
              Object.fromEntries(Object.entries(current).filter(([k]) => !k.startsWith('items')))
            );
          setItems(next);
        }}
      />
      <Section title="Kiện hàng">
        {PARCEL.map(text)}
        <p
          className={`text-xs sm:col-span-2 ${errors['parcels[0]'] ? 'text-[var(--status-risk-text)]' : 'text-[var(--text-muted)]'}`}
        >
          {errors['parcels[0]'] ?? 'Nhập đủ dài, rộng, cao hoặc bỏ trống cả ba.'}
        </p>
      </Section>
      <Section title="Thu hộ, phí và ghi chú">
        {text(COD)}
        {select(
          'fee_payer',
          'Bên trả phí vận chuyển',
          Object.entries(FEE_PAYER_LABELS),
          'Chọn bên trả phí'
        )}
        <Field className="sm:col-span-2" path="note" label="Ghi chú giao hàng" error={errors.note}>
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
      <div className="border-t border-[var(--border-subtle)] pt-5 flex flex-col gap-3">
        <SubmitFeedback failure={failure} errors={errors} />
        <button
          type="submit"
          className="btn-primary self-start"
          disabled={saving}
          aria-busy={saving}
        >
          {saving ? 'Đang lưu…' : 'Lưu đơn'}
        </button>
      </div>
    </form>
  );
}
