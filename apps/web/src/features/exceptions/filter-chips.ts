import type { WorkboxFilters } from './exceptions-api';
import { type RangeKey, UNASSIGNED } from './filter-query';
import { CARRIER_LABEL, DUE_BADGE, STATUS_LABEL, TYPE_LABEL } from './labels';

export interface FilterChip {
  id: string;
  label: string;
  /** The applied keys the chip stands for; removing the chip removes them all. */
  keys: (keyof WorkboxFilters)[];
}

export interface ChipContext {
  userId: string | null;
  /** D27: an owner's display name, when the page or the picker list names them. */
  ownerName?: (id: string) => string | null;
  /** Warehouse names by lowercase id, when the warehouse list could be read. */
  warehouseName: (id: string) => string | null;
}

const vnd = (n: number) => `${n.toLocaleString('vi-VN')} ₫`;
const plain = (unit: string) => (n: number) => `${n.toLocaleString('vi-VN')} ${unit}`;

function range(
  filters: WorkboxFilters,
  label: string,
  min: RangeKey,
  max: RangeKey,
  show: (n: number) => string
): FilterChip | null {
  const [low, high] = [filters[min], filters[max]];
  if (low === undefined && high === undefined) return null;
  let text = `${label} từ ${show(low ?? 0)}`;
  if (low !== undefined && high !== undefined) text = `${label}: ${show(low)} – ${show(high)}`;
  else if (high !== undefined) text = `${label} đến ${show(high)}`;
  return { id: min, label: text, keys: [min, max] };
}

/** The applied filters as removable chips, in the order of the controls (the tab is not one). */
export function activeChips(filters: WorkboxFilters, ctx: ChipContext): FilterChip[] {
  const chips: (FilterChip | null)[] = [];
  const add = (id: keyof WorkboxFilters, label: string) => chips.push({ id, label, keys: [id] });
  if (filters.q) add('q', `Mã vận đơn: ${filters.q}`);
  if (filters.type) add('type', `Loại: ${TYPE_LABEL[filters.type]}`);
  if (filters.status) add('status', `Trạng thái: ${STATUS_LABEL[filters.status]}`);
  if (filters.carrier_code) add('carrier_code', `Hãng: ${CARRIER_LABEL[filters.carrier_code]}`);
  const owner = filters.assigned_to;
  if (owner === UNASSIGNED) add('assigned_to', 'Chưa có người xử lý');
  else if (owner && owner === ctx.userId) add('assigned_to', 'Tôi phụ trách');
  else if (owner) add('assigned_to', `Người xử lý: ${ctx.ownerName?.(owner) ?? 'Nhân viên khác'}`);
  if (filters.due_state) add('due_state', `Mức gấp: ${DUE_BADGE[filters.due_state].label}`);
  if (filters.warehouse_id) {
    const name = ctx.warehouseName(filters.warehouse_id);
    add('warehouse_id', `Kho: ${name ?? filters.warehouse_id.slice(0, 8)}`);
  }
  chips.push(range(filters, 'COD', 'cod_min', 'cod_max', vnd));
  chips.push(range(filters, 'Tuổi', 'min_age_hours', 'max_age_hours', plain('giờ')));
  chips.push(range(filters, 'Giao thất bại', 'min_attempts', 'max_attempts', plain('lần')));
  return chips.filter((chip): chip is FilterChip => chip !== null);
}

/** The filters without one chip's keys; `type` and `status` go back to "all" (''). */
export function removeChip(filters: WorkboxFilters, chip: FilterChip): WorkboxFilters {
  const next = { ...filters };
  for (const key of chip.keys) {
    if (key === 'type' || key === 'status') next[key] = '';
    else delete next[key];
  }
  return next;
}

/** "Xóa lọc": every filter off; the tab stays (it is not a filter). */
export function clearFilters(filters: WorkboxFilters): WorkboxFilters {
  return filters.status_group
    ? { type: '', status: '', status_group: filters.status_group }
    : { type: '', status: '' };
}
