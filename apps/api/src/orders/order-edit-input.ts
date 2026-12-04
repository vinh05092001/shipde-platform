import { CanonicalApiException, type CanonicalFieldError } from '../auth/auth.service';
import {
  ACK_REQUIRED_ERROR,
  missing,
  orderFieldErrors,
  parseManualOrder,
  splitAcknowledgement,
  type ManualOrderInput,
} from './order-input';
import { RELEASED_STATUSES } from '../shipment-drafts/shipment-draft-store';

/** The edit carries the version it started from; anything else is the create body (D24, D25). */
export const VERSION_FIELD = 'version';

export type OrderEdit = { input: ManualOrderInput; version: number; acknowledged: boolean };

/**
 * Parses PATCH /orders/{id}: `version` plus every create field, read by the create parser. Field
 * errors, a bad version and a missing acknowledgement are reported together in one 400. A body whose
 * only problem is the acknowledgement returns `acknowledged: false`, so the edit checks the new origin
 * first and reports both in one 400, as create does (FEAT-SRC-03 D10).
 */
export function editOrderInput(raw: unknown): OrderEdit {
  const isObject = raw !== null && typeof raw === 'object' && !Array.isArray(raw);
  const fields = new Map(isObject ? Object.entries(raw) : []);
  const submitted = fields.get(VERSION_FIELD);
  fields.delete(VERSION_FIELD);
  // A non-object body goes to the create parser unchanged, which reports it as `body`.
  const { body, acknowledged } = splitAcknowledgement(isObject ? Object.fromEntries(fields) : raw);
  const { input, errors } = parseManualOrder(body);
  const versionOk =
    typeof submitted === 'number' && Number.isSafeInteger(submitted) && submitted >= 1;
  const all: CanonicalFieldError[] = [...errors];
  if (!versionOk)
    all.push({
      field: VERSION_FIELD,
      code: missing(submitted),
      message: 'Cần phiên bản đơn đang sửa (số nguyên từ 1)',
    });
  if (all.length) throw orderFieldErrors(acknowledged ? all : [...all, { ...ACK_REQUIRED_ERROR }]);
  return { input, version: submitted as number, acknowledged };
}

/** Shipment drafts in these statuses no longer hold their order (FEAT-SHP-01 D12). */
const RELEASED_DRAFTS: ReadonlySet<string> = new Set(RELEASED_STATUSES);

/**
 * D25, D26: why a readable, writable order cannot take this edit, or null when it can. Checked in this
 * order: an ingested order, an order already headed to a carrier, then a stale version.
 */
export function editRefusal(
  order: { source_type: string; version: number },
  version: number,
  shipments: number,
  draftStatuses: string[]
): CanonicalApiException | null {
  if (order.source_type !== 'manual')
    return new CanonicalApiException(
      409,
      'ORDER_NOT_EDITABLE',
      'Đơn nhận từ hệ thống bán hàng chỉ sửa được ở nguồn',
      false
    );
  if (shipments > 0 || draftStatuses.some((status) => !RELEASED_DRAFTS.has(status)))
    return new CanonicalApiException(
      409,
      'ORDER_NOT_EDITABLE',
      'Đơn đã có vận đơn hoặc bản nháp vận đơn đang mở',
      false,
      'Hủy bản nháp vận đơn rồi sửa đơn'
    );
  if (order.version !== version) return versionConflict(order.version);
  return null;
}

/** 409 VERSION_CONFLICT; `current` is included when it was read in the edit's own snapshot. */
export function versionConflict(current?: number) {
  return new CanonicalApiException(
    409,
    'VERSION_CONFLICT',
    'Đơn đã được người khác sửa',
    false,
    'Tải lại đơn để xem bản mới nhất rồi sửa lại',
    undefined,
    undefined,
    current === undefined ? undefined : { current_version: current }
  );
}
