import type { CarrierCodeEnum } from '@prisma/client';

/**
 * FEAT-BNK-02 A1 (pure): amount, date and counterparty suggest a carrier batch for an inbound bank
 * transaction. A suggestion is never a link: a person must confirm it (BR-BNK-01).
 */

/** D4: the transfer may arrive on the batch's last reported day or up to 14 days later. */
export const DATE_WINDOW_DAYS = 14;
/** D7: at most this many candidate batches per bank line, best first. */
export const MAX_CANDIDATES = 5;
/** D5 v1: payer names per carrier; only their initials survive FEAT-IMP-05 masking. */
export const CARRIER_PAYER_NAMES: Readonly<Record<string, readonly string[]>> = Object.freeze({
  GHN: ['Giao Hang Nhanh'],
  GHTK: ['Giao Hang Tiet Kiem'],
  VIETTEL_POST: ['Buu Chinh Viettel', 'Viettel Post'],
  JT: ['J&T Express'],
});

const DAY_MS = 24 * 60 * 60 * 1000;
/** Vietnam has one offset (UTC+07:00) and no daylight saving time. */
const VN_OFFSET_MS = 7 * 60 * 60 * 1000;

export interface BankLineCandidate {
  row_number: number;
  transaction_id: string;
  posted_at: Date;
  amount_vnd: number;
  transfer_reference: string | null;
  counterparty_name_masked: string | null;
}

export interface BatchFacts {
  carrier_account_id: string;
  carrier_code: CarrierCodeEnum;
  carrier_statement_import_id: string;
  batch_ref: string;
  net_vnd: number;
  /** The batch's last `reported_on` (YYYY-MM-DD). */
  batch_date: string;
}

export type CounterpartySignal = 'MATCH' | 'NO_MATCH' | 'UNKNOWN';

export interface Suggestion {
  carrier_account_id: string;
  carrier_code: CarrierCodeEnum;
  carrier_statement_import_id: string;
  batch_ref: string;
  batch_date: string;
  days_after_batch: number;
  counterparty: CounterpartySignal;
  confidence: 'HIGH' | 'MEDIUM';
}

/** The posting instant as a Vietnam calendar day number (days since 1970-01-01). */
function vnDay(instant: Date): number {
  return Math.floor((instant.getTime() + VN_OFFSET_MS) / DAY_MS);
}

function dayOf(date: string): number {
  return Math.floor(Date.parse(`${date}T00:00:00Z`) / DAY_MS);
}

function initials(words: string): string[] {
  return words
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => ([...w][0] ?? '').toUpperCase());
}

/**
 * D5: the masked name keeps the first character of each word, so a carrier matches when the
 * initials of one of its payer names appear as consecutive words of the masked name.
 */
export function counterpartySignal(masked: string | null, carrierCode: string): CounterpartySignal {
  if (!masked) return 'UNKNOWN';
  const seen = initials(masked).join(' ');
  const names = Object.hasOwn(CARRIER_PAYER_NAMES, carrierCode)
    ? CARRIER_PAYER_NAMES[carrierCode]
    : [];
  const hit = names.some((n) => ` ${seen} `.includes(` ${initials(n).join(' ')} `));
  return hit ? 'MATCH' : 'NO_MATCH';
}

/**
 * D3-D7: a batch is suggested when its net transfer (COD minus fees) equals the amount exactly and
 * the posting day is inside the window. A batch whose reference equals the transfer reference
 * exactly belongs to the exact-reference match (FEAT-BNK-01) and is never offered here.
 */
export function suggestBatches(line: BankLineCandidate, batches: BatchFacts[]): Suggestion[] {
  const posted = vnDay(line.posted_at);
  const found: Suggestion[] = [];
  for (const b of batches) {
    if (b.net_vnd !== line.amount_vnd || b.batch_ref === line.transfer_reference) continue;
    const days = posted - dayOf(b.batch_date);
    if (!(days >= 0 && days <= DATE_WINDOW_DAYS)) continue;
    const counterparty = counterpartySignal(line.counterparty_name_masked, b.carrier_code);
    found.push({
      carrier_account_id: b.carrier_account_id,
      carrier_code: b.carrier_code,
      carrier_statement_import_id: b.carrier_statement_import_id,
      batch_ref: b.batch_ref,
      batch_date: b.batch_date,
      days_after_batch: days,
      counterparty,
      confidence: counterparty === 'MATCH' ? 'HIGH' : 'MEDIUM',
    });
  }
  return found.sort(
    (a, b) =>
      Number(b.confidence === 'HIGH') - Number(a.confidence === 'HIGH') ||
      a.days_after_batch - b.days_after_batch ||
      cmp(a.carrier_account_id, b.carrier_account_id) ||
      cmp(a.batch_ref, b.batch_ref)
  );
}

/** Code-unit order, independent of the server locale. */
function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
