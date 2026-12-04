import type { ClaimEvidenceChecklist, ClaimEvidenceItem } from '@shipde/contracts';
import { EVIDENCE } from '../claim-policies/claim-policy-input';

/** At most this many sources per checklist item; `truncated` says more exist (D5). */
export const MAX_SOURCES = 20;

export type EvidenceCode = (typeof EVIDENCE)[number];
export type SourceKind =
  | 'RETURN_ATTACHMENT'
  | 'RETURN_RECORD'
  | 'TRACKING_EVENT'
  | 'CARRIER_STATEMENT_ROW';

/** The A1 checklist before the A2 policy overlay adds `required` and `completeness`. */
export type AvailableChecklist = Omit<ClaimEvidenceChecklist, 'items' | 'completeness'> & {
  items: Omit<ClaimEvidenceItem, 'required'>[];
};

/** One piece of stored evidence, already tenant- and scope-checked by the service. */
export type EvidenceSource = { kind: SourceKind; ref_id: string; recorded_at: Date };

export type ClaimRow = {
  id: string;
  shipment_id: string;
  claim_type: string;
  status: ClaimEvidenceChecklist['claim_status'];
};

/** Rows the service found for one claim, each list newest first. */
export type EvidenceRows = {
  returnRecord: { id: string; photos: number; recorded_at: Date } | null;
  attachments: { id: string; created_at: Date }[];
  deliveredEvents: { id: string; occurred_at: Date }[];
  statementRows: { id: string; recorded_at: Date }[];
};

/**
 * D3: which stored record counts as which checklist code. Codes with no source on main
 * (packing photo or video, invoice, correspondence) stay unavailable until their upload exists.
 */
export function sourcesByCode(rows: EvidenceRows): Record<EvidenceCode, EvidenceSource[]> {
  const receipt: EvidenceSource[] = rows.attachments.map((a) => ({
    kind: 'RETURN_ATTACHMENT',
    ref_id: a.id,
    recorded_at: a.created_at,
  }));
  // A return record with stored receipt photos counts; one without photos proves nothing.
  if (rows.returnRecord && rows.returnRecord.photos > 0)
    receipt.push({
      kind: 'RETURN_RECORD',
      ref_id: rows.returnRecord.id,
      recorded_at: rows.returnRecord.recorded_at,
    });
  return {
    PACKING_PHOTO: [],
    PACKING_VIDEO: [],
    INVOICE: [],
    DELIVERY_PROOF: rows.deliveredEvents.map((e) => ({
      kind: 'TRACKING_EVENT',
      ref_id: e.id,
      recorded_at: e.occurred_at,
    })),
    RETURN_RECEIPT_PHOTO: receipt,
    CARRIER_STATEMENT: rows.statementRows.map((r) => ({
      kind: 'CARRIER_STATEMENT_ROW',
      ref_id: r.id,
      recorded_at: r.recorded_at,
    })),
    CORRESPONDENCE: [],
  };
}

/** Newest first, then by kind and id, so equal timestamps keep a stable order. */
function newestFirst(a: EvidenceSource, b: EvidenceSource) {
  const t = b.recorded_at.getTime() - a.recorded_at.getTime();
  if (t !== 0) return t;
  if (a.kind !== b.kind) return a.kind < b.kind ? -1 : 1;
  return a.ref_id < b.ref_id ? -1 : a.ref_id > b.ref_id ? 1 : 0;
}

/** The checklist in the fixed claim policy code order, every code present exactly once. */
export function checklistView(claim: ClaimRow, rows: EvidenceRows): AvailableChecklist {
  const found = sourcesByCode(rows);
  const items = EVIDENCE.map((code) => {
    const all = [...found[code]].sort(newestFirst);
    return {
      code,
      available: all.length > 0,
      sources: all.slice(0, MAX_SOURCES).map((s) => ({
        kind: s.kind,
        ref_id: s.ref_id,
        recorded_at: s.recorded_at.toISOString(),
      })),
      truncated: all.length > MAX_SOURCES,
    };
  });
  return {
    claim_id: claim.id,
    shipment_id: claim.shipment_id,
    claim_type: claim.claim_type,
    claim_status: claim.status,
    available_count: items.filter((i) => i.available).length,
    items,
  };
}
