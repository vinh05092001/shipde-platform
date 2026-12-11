import { closed, isObject } from '@/features/cod-ledger/cod-ledger-api';

export interface QuoteReliability {
  metric: 'DELIVERY_SUCCESS_RATE';
  scope: 'SHOP_CARRIER';
  window_days: 30;
  delivered: number | null;
  settled: number | null;
  rate: number | null;
  level: 'HIDDEN' | 'INDICATIVE' | 'RANKABLE';
}

export function isQuoteReliability(value: unknown): value is QuoteReliability {
  if (
    !isObject(value) ||
    !closed(value, ['metric', 'scope', 'window_days', 'delivered', 'settled', 'rate', 'level'])
  )
    return false;
  if (
    value.metric !== 'DELIVERY_SUCCESS_RATE' ||
    value.scope !== 'SHOP_CARRIER' ||
    value.window_days !== 30
  )
    return false;
  const { delivered, settled, rate, level } = value;
  if (delivered === null && settled === null) return rate === null && level === 'HIDDEN';
  if (
    typeof delivered !== 'number' ||
    typeof settled !== 'number' ||
    !Number.isSafeInteger(delivered) ||
    !Number.isSafeInteger(settled) ||
    delivered < 0 ||
    delivered > settled
  )
    return false;
  if (settled < 30) return rate === null && level === 'HIDDEN';
  return rate === delivered / settled && level === (settled < 100 ? 'INDICATIVE' : 'RANKABLE');
}
