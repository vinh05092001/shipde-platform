'use client';

import React, { useState } from 'react';
import { Filter, X } from 'lucide-react';
import { CARRIER_LABEL, STATUS_LABEL } from '@/features/tracking/labels';
import {
  CARRIERS,
  NO_FILTERS,
  STATUSES,
  filterErrors,
  hasFilters,
  shortId,
  type ShipmentCarrier,
  type ShipmentFilters,
  type ShipmentStatus,
  type WarehouseOption,
} from './api';

type Field = keyof ShipmentFilters;
type Draft = Record<Field, string>;

export interface ShipmentFilterFormProps {
  applied: ShipmentFilters;
  /** The shop's warehouses, or null while unknown (the applied one is still offered). */
  warehouses: WarehouseOption[] | null;
  /** A request is in flight: applying and clearing do nothing until it settles. */
  pending: boolean;
  onApply: (filters: ShipmentFilters) => void;
}

const toDraft = (filters: ShipmentFilters): Draft => ({
  status: filters.status ?? '',
  carrier: filters.carrier ?? '',
  createdFrom: filters.createdFrom ?? '',
  createdTo: filters.createdTo ?? '',
  warehouseId: filters.warehouseId ?? '',
  q: filters.q ?? '',
});

/** Blank inputs mean "any"; the search is sent trimmed. */
export function draftFilters(draft: Draft): ShipmentFilters {
  const value = (field: Field) => {
    const text = field === 'q' ? draft[field].trim().normalize('NFC') : draft[field].trim();
    return text === '' ? null : text;
  };
  return {
    status: value('status') as ShipmentStatus | null,
    carrier: value('carrier') as ShipmentCarrier | null,
    createdFrom: value('createdFrom'),
    createdTo: value('createdTo'),
    warehouseId: value('warehouseId'),
    q: value('q'),
  };
}

const INPUT = 'modern-input h-10 w-full rounded-md px-3';
const LABEL = 'flex min-w-0 flex-col gap-1 text-sm font-medium text-(--text-primary)';

/** FEAT-SHP-08 D3 filters. Values apply only on submit; a refused value never leaves the browser. */
export function ShipmentFilterForm({
  applied,
  warehouses,
  pending,
  onApply,
}: ShipmentFilterFormProps) {
  const [draft, setDraft] = useState<Draft>(() => toDraft(applied));
  const [errors, setErrors] = useState<Partial<Record<Field, string>>>({});
  const set = (field: Field) => (event: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setDraft((prev) => ({ ...prev, [field]: event.target.value }));
  const describe = (field: Field) => ({
    id: `shipment-filter-${field}`,
    'aria-invalid': errors[field] ? true : undefined,
    'aria-describedby': errors[field] ? `shipment-filter-${field}-error` : undefined,
  });
  const message = (field: Field) =>
    errors[field] ? (
      <span id={`shipment-filter-${field}-error`} className="text-xs text-(--status-risk-text)">
        {errors[field]}
      </span>
    ) : null;

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (pending) return;
    const next = draftFilters(draft);
    const found = filterErrors(next);
    setErrors(found);
    if (Object.keys(found).length) return;
    onApply(next);
  };
  const clear = () => {
    if (pending) return;
    setDraft(toDraft(NO_FILTERS));
    setErrors({});
    onApply(NO_FILTERS);
  };

  const options = warehouses ?? [];
  const appliedUnknown =
    applied.warehouseId !== null && !options.some((option) => option.id === applied.warehouseId);
  const anyDraft = Object.values(draft).some((value) => value !== '');

  return (
    <form
      onSubmit={submit}
      aria-label="Lọc vận đơn"
      data-testid="shipment-filter-form"
      className="grid gap-3 border-b border-(--border-subtle) pb-4 sm:grid-cols-2 lg:grid-cols-3"
    >
      <div className={`${LABEL} sm:col-span-2 lg:col-span-3`}>
        <label htmlFor="shipment-filter-q">Tìm mã vận đơn hoặc mã đơn</label>
        <input
          name="q"
          className={`${INPUT} font-mono`}
          value={draft.q}
          placeholder="Từ 3 đến 64 ký tự"
          autoComplete="off"
          onChange={set('q')}
          {...describe('q')}
        />
        {message('q')}
      </div>
      <div className={LABEL}>
        <label htmlFor="shipment-filter-status">Trạng thái</label>
        <select
          name="status"
          className={INPUT}
          value={draft.status}
          onChange={set('status')}
          {...describe('status')}
        >
          <option value="">Tất cả trạng thái</option>
          {STATUSES.map((status) => (
            <option key={status} value={status}>
              {STATUS_LABEL[status]}
            </option>
          ))}
        </select>
        {message('status')}
      </div>
      <div className={LABEL}>
        <label htmlFor="shipment-filter-carrier">Hãng vận chuyển</label>
        <select
          name="carrier_code"
          className={INPUT}
          value={draft.carrier}
          onChange={set('carrier')}
          {...describe('carrier')}
        >
          <option value="">Tất cả hãng</option>
          {CARRIERS.map((carrier) => (
            <option key={carrier} value={carrier}>
              {CARRIER_LABEL[carrier]}
            </option>
          ))}
        </select>
        {message('carrier')}
      </div>
      <div className={LABEL}>
        <label htmlFor="shipment-filter-warehouseId">Kho</label>
        <select
          name="warehouse_id"
          className={INPUT}
          value={draft.warehouseId}
          onChange={set('warehouseId')}
          {...describe('warehouseId')}
        >
          <option value="">Tất cả kho</option>
          {appliedUnknown && (
            <option value={applied.warehouseId!}>Kho {shortId(applied.warehouseId!)}</option>
          )}
          {options.map((option) => (
            <option key={option.id} value={option.id}>
              {option.name}
            </option>
          ))}
        </select>
        {message('warehouseId')}
      </div>
      <div className={LABEL}>
        <label htmlFor="shipment-filter-createdFrom">Tạo từ ngày</label>
        <input
          type="date"
          name="created_from"
          className={INPUT}
          value={draft.createdFrom}
          onChange={set('createdFrom')}
          {...describe('createdFrom')}
        />
        {message('createdFrom')}
      </div>
      <div className={LABEL}>
        <label htmlFor="shipment-filter-createdTo">Đến ngày</label>
        <input
          type="date"
          name="created_to"
          className={INPUT}
          value={draft.createdTo}
          onChange={set('createdTo')}
          {...describe('createdTo')}
        />
        {message('createdTo')}
      </div>
      <div className="flex items-end gap-2">
        <button
          type="submit"
          data-testid="shipment-filter-apply"
          className="btn-primary inline-flex h-10 items-center gap-2 rounded-md px-4"
          disabled={pending}
        >
          <Filter aria-hidden="true" className="h-4 w-4" />
          Lọc
        </button>
        <button
          type="button"
          data-testid="shipment-filter-clear"
          className="btn-secondary inline-flex h-10 items-center gap-2 rounded-md px-4"
          disabled={pending || (!hasFilters(applied) && !anyDraft)}
          onClick={clear}
        >
          <X aria-hidden="true" className="h-4 w-4" />
          Xóa bộ lọc
        </button>
      </div>
    </form>
  );
}
