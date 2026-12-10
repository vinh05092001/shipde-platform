import type { Prisma } from '@prisma/client';
import type { CodLedgerBankLeg, CodLedgerBankStatus } from '@shipde/contracts';
import { vnd } from './cod-ledger-view';

/** A ledger shipment as the bank leg needs it: its waybill and its own carrier account (D15). */
export type BankShipment = { id: string; tracking_code: string; carrier_account_id: string };

/**
 * One FEAT-BNK-03 settlement batch that names a shipment (D15): the COD its lines report for the
 * shipment, the batch's net transfer (null when a line has no amount) and its live allocations.
 */
export type BatchHit = {
  shipment_id: string;
  carrier_statement_import_id: string;
  batch_ref: string;
  line_cod_vnd: bigint;
  net_vnd: bigint | null;
  allocated_vnd: bigint;
  pending_statement_import_id?: string | null;
};

/** D16/D17 bank leg with the received amount kept exact for the summary. */
export type BankLeg = { leg: CodLedgerBankLeg; received: bigint | null };

/**
 * D15: the batches whose effective STAGED revision names the shipment's waybill on its account.
 * For a closed period, only the pin counts (no pin means no bank leg). A newer revision is
 * reported separately, even if it removes the waybill. Net and allocations use FEAT-BNK-03's rule
 * (D4) and its live links only,
 * so a reversed allocation (deleted, FEAT-BNK-03 D13) never counts. Every table is filtered by the
 * session shop; values are bound, never interpolated.
 */
export async function batchHits(
  tx: Prisma.TransactionClient,
  merchant_id: string,
  shipments: BankShipment[]
): Promise<BatchHit[]> {
  if (shipments.length === 0) return [];
  const ids = shipments.map((s) => s.id);
  const codes = shipments.map((s) => s.tracking_code);
  const accounts = shipments.map((s) => s.carrier_account_id);
  return tx.$queryRaw<BatchHit[]>`
    WITH hit AS (
      SELECT s.id AS shipment_id, i.carrier_account_id, i.id AS import_id, l.batch_ref,
             i.revision, p.status = 'CLOSED' AS closed,
             COALESCE(SUM(l.cod_vnd), 0)::bigint AS line_cod_vnd
      FROM unnest(${ids}::uuid[], ${codes}::text[], ${accounts}::uuid[]) AS s(id, code, account_id)
      JOIN carrier_statement_import_lines l
        ON l.merchant_id = ${merchant_id}::uuid AND l.waybill = s.code
       AND l.status <> 'ERROR' AND l.batch_ref IS NOT NULL
      JOIN carrier_statement_imports i
        ON i.id = l.import_id AND i.merchant_id = l.merchant_id
       AND i.status = 'STAGED' AND i.carrier_account_id = s.account_id
      LEFT JOIN settlement_batches b
        ON b.merchant_id = i.merchant_id AND b.carrier_account_id = i.carrier_account_id
       AND b.external_batch_ref = l.batch_ref
      LEFT JOIN audit_periods p ON p.merchant_id = b.merchant_id AND p.id = b.period_id
      WHERE CASE WHEN p.status = 'CLOSED' THEN i.id = b.closed_statement_import_id
        ELSE NOT EXISTS (
        SELECT 1 FROM carrier_statement_imports n
        JOIN carrier_statement_import_lines nl ON nl.import_id = n.id AND nl.merchant_id = n.merchant_id
        WHERE n.merchant_id = i.merchant_id AND n.carrier_account_id = i.carrier_account_id
          AND n.status = 'STAGED' AND n.revision > i.revision
          AND nl.status <> 'ERROR' AND nl.batch_ref = l.batch_ref)
      END
      GROUP BY s.id, i.carrier_account_id, i.id, i.revision, l.batch_ref, p.status
    )
    SELECT h.shipment_id::text AS shipment_id, h.import_id::text AS carrier_statement_import_id,
           h.batch_ref, h.line_cod_vnd,
           (SELECT (SUM(b.cod_vnd) - SUM(b.fee_total_vnd))::bigint
              FROM carrier_statement_import_lines b
             WHERE b.import_id = h.import_id AND b.merchant_id = ${merchant_id}::uuid
               AND b.batch_ref = h.batch_ref AND b.status <> 'ERROR') AS net_vnd,
           (SELECT COALESCE(SUM(a.amount_vnd), 0)::bigint FROM bank_allocations a
             WHERE a.merchant_id = ${merchant_id}::uuid AND a.carrier_account_id = h.carrier_account_id
               AND a.batch_ref = h.batch_ref) AS allocated_vnd,
           CASE WHEN h.closed THEN (
             SELECT n.id::text FROM carrier_statement_imports n
             WHERE n.merchant_id = ${merchant_id}::uuid AND n.carrier_account_id = h.carrier_account_id
               AND n.status = 'STAGED' AND n.revision > h.revision
               AND EXISTS (
                 SELECT 1 FROM carrier_statement_import_lines nl
                 WHERE nl.import_id = n.id AND nl.merchant_id = n.merchant_id
                   AND nl.batch_ref = h.batch_ref AND nl.status <> 'ERROR')
             ORDER BY n.revision DESC
             LIMIT 1) END AS pending_statement_import_id
    FROM hit h`;
}

function status(net: bigint, allocated: bigint): CodLedgerBankStatus {
  if (net <= 0n) return 'NO_TRANSFER_DUE';
  if (allocated === 0n) return 'AWAITING_BANK';
  return allocated < net ? 'PARTIALLY_RECEIVED' : 'RECEIVED';
}

/**
 * D16/D17: one line's bank leg. An account outside the caller's grants shows no batch figure; one
 * batch is judged by its allocations against its net; a received amount exists only when the whole
 * net is evidenced and is never prorated from a partly paid batch (DEC-009, BR-BNK-04).
 */
export function bankLeg(shipmentId: string, granted: boolean, all: BatchHit[]): BankLeg {
  const none = (bank_status: CodLedgerBankStatus): BankLeg => ({
    leg: { shipment_id: shipmentId, bank_status, bank_received_cod_vnd: null, bank_batch: null },
    received: null,
  });
  if (!granted) return none('RESTRICTED');
  const hits = all.filter((h) => h.shipment_id === shipmentId);
  if (hits.length === 0) return none('NOT_IN_BATCH');
  if (hits.length > 1) return none('MULTIPLE_BATCHES');
  const [hit] = hits;
  // FEAT-BNK-03 D8: a batch whose net cannot be computed is a stored-data fault; fail closed.
  if (hit.net_vnd === null) throw new RangeError('batch net amount missing');
  const bank_status = status(hit.net_vnd, hit.allocated_vnd);
  const received = bank_status === 'RECEIVED' ? hit.line_cod_vnd : null;
  return {
    leg: {
      shipment_id: shipmentId,
      bank_status,
      bank_received_cod_vnd: received === null ? null : vnd(received),
      bank_batch: {
        batch_ref: hit.batch_ref,
        carrier_statement_import_id: hit.carrier_statement_import_id,
        net_vnd: vnd(hit.net_vnd),
        allocated_vnd: vnd(hit.allocated_vnd),
        ...(hit.pending_statement_import_id && {
          pending_statement_import_id: hit.pending_statement_import_id,
        }),
      },
    },
    received,
  };
}
