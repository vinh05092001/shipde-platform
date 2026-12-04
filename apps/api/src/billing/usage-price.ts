import type { UsagePriceVersion } from '@shipde/contracts';

/** The price columns the ledger query adds to each row (D17): the charge's version, or all null. */
export type PriceColumns = {
  price_version_id: string | null;
  price_code: string | null;
  unit_price_vnd: number | null;
  price_effective_from: Date | null;
};

/** The totals query's one row (D18): the period's signed sum and its unpriced line count. */
export type AmountRow = { amount_vnd: bigint | number; unpriced_lines: number };

/** Unreachable under the table CHECKs and the query's casts; a wrong amount is never shown. */
function failClosed(): never {
  throw new Error('Unknown billing price amount');
}

/** D19: an integer VND amount, from bigint or number, only when it is a safe integer. */
export function vnd(value: bigint | number): number {
  const n = typeof value === 'bigint' ? Number(value) : value;
  if (!Number.isSafeInteger(n) || (typeof value === 'bigint' && BigInt(n) !== value)) failClosed();
  return n;
}

/**
 * D17/D18: a line is priced by its charge's version (an adjustment by the version that priced the
 * charge), amount = units x unit price in integer VND. Without a version both are null.
 */
export function linePrice(
  row: PriceColumns,
  units: -1 | 1
): { price_version: UsagePriceVersion | null; amount_vnd: number | null } {
  if (row.price_version_id === null) return { price_version: null, amount_vnd: null };
  const price = row.unit_price_vnd;
  if (
    row.price_code === null ||
    !(row.price_effective_from instanceof Date) ||
    price === null ||
    vnd(price) < 0
  )
    failClosed();
  return {
    price_version: {
      id: row.price_version_id,
      code: row.price_code,
      unit_price_vnd: price,
      effective_from: row.price_effective_from.toISOString(),
    },
    amount_vnd: units * price,
  };
}

/**
 * D18: the period's amount over every line (all pages), or null when any line is unpriced, so a
 * partial sum is never presented as the bill. The unpriced line count is always given.
 */
export function amountTotals(row: AmountRow | undefined) {
  if (!row) failClosed();
  const unpriced_lines = vnd(row.unpriced_lines);
  if (unpriced_lines < 0) failClosed();
  const amount = vnd(row.amount_vnd);
  return { amount_vnd: unpriced_lines > 0 ? null : amount, unpriced_lines };
}
