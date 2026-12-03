/** An exactly matched statement row (FEAT-BIL-01 D3). */
export type ExactRow = { id: string; line_number: number; matched_shipment_id: string };
/** A shipment of the session shop on the statement's carrier account. */
export type AccountShipment = { id: string; tracking_code: string };
/** One billable waybill and the evidence it is billed from. */
export type BillableCandidate = { waybill: string; shipment_id: string; statement_row_id: string };

const byLine = (a: ExactRow, b: ExactRow) =>
  a.line_number - b.line_number || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * D3/D4: one candidate per waybill. A statement lists several fee lines per waybill; the first exact
 * line (lowest line number, then id) is the evidence. A row matched to a shipment that is not this
 * shop's, or not on the statement's carrier account, is not conclusive and is never billed.
 */
export function billableCandidates(
  rows: readonly ExactRow[],
  shipments: readonly AccountShipment[]
): { candidates: BillableCandidate[]; billableRows: number } {
  const waybillOf = new Map(shipments.map((s) => [s.id, s.tracking_code]));
  const seen = new Map<string, BillableCandidate>();
  let billableRows = 0;
  for (const row of [...rows].sort(byLine)) {
    const waybill = waybillOf.get(row.matched_shipment_id);
    if (waybill === undefined) continue;
    billableRows += 1;
    if (!seen.has(waybill))
      seen.set(waybill, {
        waybill,
        shipment_id: row.matched_shipment_id,
        statement_row_id: row.id,
      });
  }
  return { candidates: [...seen.values()], billableRows };
}

/** D6: the statement's billing state, the same on every repeat of the command. */
export function billingSummary(
  statementId: string,
  candidates: readonly BillableCandidate[],
  billedFrom: ReadonlyMap<string, string>,
  totalRows: number,
  billableRows: number,
  recorded: number
) {
  let billed = 0;
  let elsewhere = 0;
  for (const c of candidates) {
    const source = billedFrom.get(c.waybill);
    if (source === statementId) billed += 1;
    else if (source !== undefined) elsewhere += 1;
  }
  return {
    statement_id: statementId,
    billed_waybills: billed,
    already_billed_waybills: elsewhere,
    not_billable_rows: totalRows - billableRows,
    recorded,
  };
}
