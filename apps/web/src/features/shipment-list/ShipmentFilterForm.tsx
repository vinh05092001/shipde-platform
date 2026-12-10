'use client';

import React, { useState } from 'react';
import { FilterBar } from '@/components/ui/FilterBar';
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
  /** A request is in flight. A new change still applies: the newer request replaces it. */
  pending?: boolean;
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

/**
 * FEAT-SHP-08 D3 filters on the shared FilterBar (FEAT-COM-11 design foundation): search, status
 * and carrier in the main row; warehouse and created dates behind "Thêm bộ lọc". Every committed
 * change applies on its own; a refused value never leaves the browser and keeps its message.
 */
export function ShipmentFilterForm({ applied, warehouses, onApply }: ShipmentFilterFormProps) {
  const appliedKey = JSON.stringify(applied);
  const [seen, setSeen] = useState(appliedKey);
  const [draft, setDraft] = useState<Draft>(() => toDraft(applied));
  const [errors, setErrors] = useState<Partial<Record<Field, string>>>({});
  // New filters in force (Back, reload, clear) replace the shown values.
  if (appliedKey !== seen) {
    setSeen(appliedKey);
    setDraft(toDraft(applied));
    setErrors({});
  }

  const change = (values: Partial<Draft>) => {
    const next = { ...draft, ...values };
    setDraft(next);
    const filters = draftFilters(next);
    const found = filterErrors(filters);
    setErrors(found);
    if (Object.keys(found).length) return;
    if (JSON.stringify(filters) !== appliedKey) onApply(filters);
  };
  const clear = () => {
    setDraft(toDraft(NO_FILTERS));
    setErrors({});
    if (hasFilters(applied)) onApply(NO_FILTERS);
  };

  const shown = toDraft(applied);
  const options = warehouses ?? [];
  const appliedUnknown =
    applied.warehouseId !== null && !options.some((option) => option.id === applied.warehouseId);
  const warehouseOptions = [
    ...(appliedUnknown
      ? [{ value: applied.warehouseId!, label: `Kho ${shortId(applied.warehouseId!)}` }]
      : []),
    ...options.map((option) => ({ value: option.id, label: option.name })),
  ];
  const field = (id: Field) => ({
    id,
    value: draft[id],
    appliedValue: shown[id],
    error: errors[id],
  });

  return (
    <FilterBar
      label="Lọc vận đơn"
      idPrefix="shipment-filter"
      onChange={(id, value) => change({ [id]: value })}
      onRangeChange={(fromId, from, toId, to) => change({ [fromId]: from, [toId]: to })}
      onClear={clear}
      fields={[
        {
          ...field('q'),
          kind: 'search',
          name: 'q',
          label: 'Tìm mã vận đơn hoặc mã đơn',
          placeholder: 'Từ 3 đến 64 ký tự',
          mono: true,
        },
        {
          ...field('status'),
          kind: 'select',
          name: 'status',
          label: 'Trạng thái',
          allLabel: 'Tất cả trạng thái',
          options: STATUSES.map((status) => ({ value: status, label: STATUS_LABEL[status] })),
        },
        {
          ...field('carrier'),
          kind: 'select',
          name: 'carrier_code',
          label: 'Hãng vận chuyển',
          allLabel: 'Tất cả hãng',
          options: CARRIERS.map((carrier) => ({ value: carrier, label: CARRIER_LABEL[carrier] })),
        },
        {
          ...field('warehouseId'),
          kind: 'select',
          name: 'warehouse_id',
          label: 'Kho',
          allLabel: 'Tất cả kho',
          options: warehouseOptions,
          advanced: true,
        },
        {
          ...field('createdFrom'),
          kind: 'date-range',
          label: 'Ngày tạo',
          toId: 'createdTo',
          toValue: draft.createdTo,
          appliedToValue: shown.createdTo,
          error: errors.createdFrom ?? errors.createdTo,
          rangeChipLabels: { from: 'Tạo từ ngày', to: 'Đến ngày' },
          advanced: true,
        },
      ]}
    />
  );
}
