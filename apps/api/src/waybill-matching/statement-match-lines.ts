import type { StatementWaybillMatchLine } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { UUID } from '../carrier-statements/statement-input';
import { paging, splitQuery } from '../carrier-statements/statement-read-query';

/** One stored A2 result as the page query returns it (shipment id as text). */
export interface StoredLine {
  row_number: number;
  waybill: string;
  rule: string;
  status: string;
  reason: string | null;
  shipment_id: string | null;
}

type Item = StatementWaybillMatchLine;

/** D21: a missing, malformed, foreign or out-of-account-scope import is the same 404. */
export function linesNotFound(): never {
  throw new CanonicalApiException(404, 'RESOURCE_NOT_FOUND', 'Không tìm thấy bảng kê');
}

/** D21: a BLOCKED import has no match results to list. */
export function linesNotStaged(): never {
  throw new CanonicalApiException(409, 'IMPORT_NOT_STAGED', 'Bảng kê bị chặn, chưa được khớp');
}

/** The import id of the path; anything but a UUID is answered like an unknown import (D21). */
export function linesImportId(id: unknown): string {
  if (typeof id !== 'string' || !UUID.test(id)) linesNotFound();
  return id.toLowerCase();
}

/**
 * D20: `limit` and `cursor`, each at most once, read from the raw request target by the
 * FEAT-IMP-04 A2 reader (unknown or repeated keys are 400 naming only the field).
 */
export function linesQuery(url: string) {
  return paging(splitQuery(url, ['limit', 'cursor']));
}

/** D20: the cursor is bound to the listing kind, the shop and the import. */
export function linesBinding(merchantId: string, importId: string) {
  return ['waybill-match-lines', merchantId.toLowerCase(), importId];
}

/**
 * D21: the closed item. A matched shipment is named only when `visible` holds it (the caller's
 * order read rule); otherwise the line keeps its status and says the shipment is out of scope.
 */
export function lineItem(row: StoredLine, visible: ReadonlySet<string>): Item {
  const inScope = row.shipment_id !== null && visible.has(row.shipment_id);
  return {
    row_number: row.row_number,
    waybill: row.waybill,
    rule: row.rule as Item['rule'],
    status: row.status as Item['status'],
    reason: row.reason as Item['reason'],
    shipment_id: inScope ? row.shipment_id : null,
    shipment_in_scope: row.shipment_id === null || inScope,
  };
}

/** The shipments named by the results of a page, without repeats. */
export function pageShipments(rows: readonly StoredLine[]): string[] {
  return [...new Set(rows.flatMap((r) => (r.shipment_id ? [r.shipment_id] : [])))];
}
