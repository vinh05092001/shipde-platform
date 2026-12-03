/**
 * FEAT-SET-02 D4 (BR-MIS-01): the minimum remittance threshold is tested once per carrier account
 * and batch, on the batch total plus the opening carry-forward, never on each waybill. Below the
 * threshold nothing is remitted and the whole amount carries forward to the next batch; at or above
 * it the whole amount, carry included, is remitted and the carry closes at zero.
 */
export type RemittanceOutcome = 'REMIT' | 'CARRY_FORWARD';

export interface AccountRemittanceInput {
  /** Expected COD of each delivered waybill of one carrier account in one batch, whole VND. */
  waybill_cod_vnd: readonly number[];
  /** Carry-forward closed by the previous batch of the same account, whole VND. */
  opening_carry_vnd: number;
  /** The account's minimum remittance threshold, whole VND. */
  minimum_remittance_vnd: number;
}

export interface AccountRemittance {
  batch_total_vnd: number;
  due_vnd: number;
  outcome: RemittanceOutcome;
  remit_vnd: number;
  closing_carry_vnd: number;
}

/** Whole, non-negative and exact in a double; anything else is a data error, never rounded. */
function amount(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${field} must be a non-negative safe integer VND amount`);
  }
  return value;
}

function add(a: number, b: number): number {
  const sum = a + b;
  if (!Number.isSafeInteger(sum)) throw new RangeError('VND total exceeds the exact integer range');
  return sum;
}

export function evaluateAccountRemittance(input: AccountRemittanceInput): AccountRemittance {
  if (!Array.isArray(input.waybill_cod_vnd)) throw new RangeError('waybill_cod_vnd must be a list');
  // An index loop, not reduce: reduce skips an empty slot, and a waybill whose amount is missing
  // must stop the decision instead of being left out of the total.
  let batch = 0;
  for (let i = 0; i < input.waybill_cod_vnd.length; i += 1) {
    batch = add(batch, amount(input.waybill_cod_vnd[i], `waybill_cod_vnd[${i}]`));
  }
  const due = add(batch, amount(input.opening_carry_vnd, 'opening_carry_vnd'));
  const minimum = amount(input.minimum_remittance_vnd, 'minimum_remittance_vnd');
  const remit = due >= minimum;
  return {
    batch_total_vnd: batch,
    due_vnd: due,
    outcome: remit ? 'REMIT' : 'CARRY_FORWARD',
    remit_vnd: remit ? due : 0,
    closing_carry_vnd: remit ? 0 : due,
  };
}
