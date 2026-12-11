import { closed, isObject } from '@/features/cod-ledger/cod-ledger-api';
import { parseStrictDateTimeMs } from '@/features/live-quotes/normalized-quote';
import { isQuoteReliability, type QuoteReliability } from './quote-reliability';

export type Handoff = 'PICKUP' | 'DROPOFF';
interface Verdict {
  status: 'CONFIRMED' | 'NOT_SUPPORTED' | 'UNVERIFIED';
  source: string;
  reason: string | null;
}
export interface QuoteFacts {
  handoff?: { pickup: Verdict; dropoff: Verdict; delivery: Verdict };
  fetched_at?: string;
  vat_included?: boolean | null;
  fees?: { code: string; amount_vnd: number }[];
  reliability?: QuoteReliability;
}
function verdict(value: unknown): value is Verdict {
  return (
    isObject(value) &&
    closed(value, ['status', 'source', 'reason']) &&
    (value.status === 'CONFIRMED' ||
      value.status === 'NOT_SUPPORTED' ||
      value.status === 'UNVERIFIED') &&
    typeof value.source === 'string' &&
    !!value.source.trim() &&
    (value.reason === null || typeof value.reason === 'string')
  );
}
const optional = ['handoff', 'fetched_at', 'fees', 'vat_included', 'reliability'];
export function decodeFacts(raw: Record<string, unknown>, required: string[]): QuoteFacts | null {
  if (!closed(raw, [...required, ...optional.filter((k) => Object.hasOwn(raw, k))])) return null;
  const facts: QuoteFacts = {};
  if ('handoff' in raw) {
    const v = raw.handoff;
    if (
      !isObject(v) ||
      !closed(v, ['delivery', 'pickup', 'dropoff']) ||
      !verdict(v.delivery) ||
      !verdict(v.pickup) ||
      !verdict(v.dropoff)
    )
      return null;
    facts.handoff = { delivery: v.delivery, pickup: v.pickup, dropoff: v.dropoff };
  }
  if ('fetched_at' in raw) {
    if (typeof raw.fetched_at !== 'string' || parseStrictDateTimeMs(raw.fetched_at) === null)
      return null;
    facts.fetched_at = raw.fetched_at;
  }
  if ('vat_included' in raw) {
    if (raw.vat_included !== null && typeof raw.vat_included !== 'boolean') return null;
    facts.vat_included = raw.vat_included;
  }
  if ('fees' in raw) {
    if (!Array.isArray(raw.fees)) return null;
    facts.fees = [];
    for (const line of raw.fees) {
      if (
        !isObject(line) ||
        !closed(line, ['code', 'amount_vnd']) ||
        typeof line.code !== 'string' ||
        !line.code.trim() ||
        typeof line.amount_vnd !== 'number' ||
        !Number.isSafeInteger(line.amount_vnd) ||
        line.amount_vnd < 0
      )
        return null;
      facts.fees.push({ code: line.code, amount_vnd: line.amount_vnd });
    }
  }
  if ('reliability' in raw) {
    if (!isQuoteReliability(raw.reliability)) return null;
    facts.reliability = raw.reliability;
  }
  return facts;
}
