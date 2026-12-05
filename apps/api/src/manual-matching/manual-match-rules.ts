import type { CarrierStatementLineMatch as MatchRow } from '@prisma/client';
import type { CarrierStatementLineMatch } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { orderInScope, type OrderOrigin, type OrderScopes } from '../orders/order-scope';

/** RBAC matrix "Run/review audit": Owner, Accountant and Finance. No new permission (D2). */
export const MATCH_PERMISSION = 'reconciliation:run_review_audit';

/** The statement line as the link decision needs it, read under its row lock. */
export interface LineState {
  id: string;
  import_id: string;
  status: string;
  import_status: string;
  carrier_account_id: string;
}

/** D4: only lines of a STAGED import without a blocking issue can be matched. */
export function assertMatchable(line: LineState): void {
  if (line.import_status !== 'STAGED' || line.status === 'ERROR') {
    throw new CanonicalApiException(
      409,
      'LINE_NOT_MATCHABLE',
      'Dòng bảng kê bị chặn hoặc lỗi, không thể khớp thủ công'
    );
  }
}

/**
 * D6: a line holds at most one LINKED match. Naming the shipment it is already linked to replays the
 * stored link; any other shipment needs an unlink first.
 */
export function linkDecision(
  active: { shipment_id: string } | null,
  shipmentId: string
): 'CREATE' | 'REPLAY' {
  if (!active) return 'CREATE';
  if (active.shipment_id === shipmentId) return 'REPLAY';
  throw new CanonicalApiException(
    409,
    'LINE_ALREADY_LINKED',
    'Dòng bảng kê đã được khớp với vận đơn khác, hãy bỏ khớp trước'
  );
}

/**
 * D3: the write rule on the shipment. The system Owner is unscoped; everyone else needs the
 * shipment's branch and warehouse in their grants, and tenant-wide search never grants a write.
 */
export function shipmentWritable(owner: boolean, scopes: OrderScopes, origin: OrderOrigin) {
  return owner || orderInScope({ ...scopes, tenantWide: false }, origin);
}

/** Closed response shape: every stored column except the tenant, plus the line's import and account. */
export function toMatch(
  row: MatchRow,
  line: Pick<LineState, 'import_id' | 'carrier_account_id'>
): CarrierStatementLineMatch {
  return {
    id: row.id,
    line_id: row.line_id,
    import_id: line.import_id,
    carrier_account_id: line.carrier_account_id,
    shipment_id: row.shipment_id,
    status: row.status as CarrierStatementLineMatch['status'],
    link_reason: row.link_reason,
    linked_by: row.linked_by,
    linked_at: row.linked_at.toISOString(),
    unlink_reason: row.unlink_reason,
    unlinked_by: row.unlinked_by,
    unlinked_at: row.unlinked_at ? row.unlinked_at.toISOString() : null,
  };
}
