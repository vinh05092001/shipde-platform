import React from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { TextField } from './fields';
import { emptyItem, MAX_ITEMS, type FieldErrors, type ItemDraft } from './form-model';

interface Props {
  items: ItemDraft[];
  errors: FieldErrors;
  onChange: (items: ItemDraft[]) => void;
}

/** Item lines in the order the API stores them (line_no follows this order). */
export function ItemsFieldset({ items, errors, onChange }: Props) {
  const update = (index: number, patch: Partial<ItemDraft>) =>
    onChange(items.map((item, i) => (i === index ? { ...item, ...patch } : item)));
  return (
    <fieldset className="border-t border-[var(--border-subtle)] py-5">
      <legend className="float-left w-full pb-3 text-sm font-semibold text-[var(--text-primary)]">
        Mặt hàng
      </legend>
      <ol className="clear-both flex flex-col gap-3">
        {items.map((item, i) => (
          <li
            key={i}
            data-testid={`item-row-${i}`}
            className="grid gap-3 sm:grid-cols-6 items-start"
          >
            <TextField
              className="sm:col-span-3"
              path={`items[${i}].name`}
              label={`Tên hàng ${i + 1}`}
              value={item.name}
              error={errors[`items[${i}].name`]}
              onChange={(name) => update(i, { name })}
            />
            <TextField
              path={`items[${i}].sku`}
              label="SKU"
              value={item.sku}
              error={errors[`items[${i}].sku`]}
              onChange={(sku) => update(i, { sku })}
            />
            <TextField
              path={`items[${i}].quantity`}
              label="Số lượng"
              inputMode="numeric"
              value={item.quantity}
              error={errors[`items[${i}].quantity`]}
              onChange={(quantity) => update(i, { quantity })}
            />
            <button
              type="button"
              className="btn-secondary sm:mt-6"
              disabled={items.length === 1}
              aria-label={`Xóa dòng hàng ${i + 1}`}
              onClick={() => onChange(items.filter((_, index) => index !== i))}
            >
              <Trash2 size={16} aria-hidden="true" />
            </button>
          </li>
        ))}
      </ol>
      {errors.items && (
        <p className="pt-2 text-xs text-[var(--status-risk-text)]">{errors.items}</p>
      )}
      <button
        type="button"
        className="btn-secondary mt-3"
        disabled={items.length >= MAX_ITEMS}
        onClick={() => onChange([...items, emptyItem()])}
      >
        <Plus size={16} aria-hidden="true" />
        Thêm dòng hàng
      </button>
    </fieldset>
  );
}
