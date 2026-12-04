import type { CodBankStatus, CodDashboard, CodLedgerBankStatus } from '@shipde/contracts';
import { vnd } from '../cod-ledger/cod-ledger-view';

/** CodLedgerBankStatus order: one count per status, zero counts included (D12). */
const BANK_STATUSES: readonly CodLedgerBankStatus[] = [
  'NOT_IN_BATCH',
  'MULTIPLE_BATCHES',
  'RESTRICTED',
  'NO_TRANSFER_DUE',
  'AWAITING_BANK',
  'PARTIALLY_RECEIVED',
  'RECEIVED',
];

/** A dashboard shipment's FEAT-COD-01 bank leg: its status and its D17 received amount (D9). */
export type BankFacts = {
  cod_amount: bigint;
  bank_status: CodLedgerBankStatus;
  received: bigint | null;
};

/** Received count and amount of a set of shipments, with its D11 evidence status. */
export type Evidence = { status: CodBankStatus; count: number; amount: number | null };

/**
 * D11: NO_EVIDENCE when no shipment of the set is RECEIVED, PARTLY_EVIDENCED when some are,
 * EVIDENCED when all are. The amount sums RECEIVED amounts only and is null under NO_EVIDENCE,
 * so zero is never shown as money received; nothing is taken from a carrier report (DEC-009).
 */
export function evidence(shipments: Iterable<BankFacts>): Evidence {
  let total = 0;
  let count = 0;
  let sum = 0n;
  for (const s of shipments) {
    total += 1;
    if (s.received === null) continue;
    count += 1;
    sum += s.received;
  }
  if (count === 0) return { status: 'NO_EVIDENCE', count, amount: null };
  return { status: count < total ? 'PARTLY_EVIDENCED' : 'EVIDENCED', count, amount: vnd(sum) };
}

/** D11, D12: the window's bank block; each shipment counted once, whatever its carrier state. */
export function bankBlock(shipments: BankFacts[]): CodDashboard['bank'] {
  const per = new Map(BANK_STATUSES.map((s) => [s, { count: 0, expected: 0n }]));
  for (const s of shipments) {
    const b = per.get(s.bank_status) as { count: number; expected: bigint };
    b.count += 1;
    b.expected += s.cod_amount;
  }
  const e = evidence(shipments);
  return {
    status: e.status,
    received_cod_vnd: e.amount,
    received_count: e.count,
    statuses: BANK_STATUSES.map((bank_status) => {
      const b = per.get(bank_status) as { count: number; expected: bigint };
      return { bank_status, shipment_count: b.count, expected_cod_vnd: vnd(b.expected) };
    }),
  };
}
