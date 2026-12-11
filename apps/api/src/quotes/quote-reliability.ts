import type { components } from '@shipde/contracts';
import { DEFAULT_DAYS } from '../carrier-performance/carrier-performance-window';

export function quoteReliability(
  counts: { delivered: number; settled: number } | null
): components['schemas']['QuoteReliability'] {
  const hidden = counts === null || counts.settled < 30;
  return {
    metric: 'DELIVERY_SUCCESS_RATE',
    scope: 'SHOP_CARRIER',
    window_days: DEFAULT_DAYS,
    delivered: counts?.delivered ?? null,
    settled: counts?.settled ?? null,
    rate: hidden ? null : counts.delivered / counts.settled,
    level: hidden ? 'HIDDEN' : counts.settled < 100 ? 'INDICATIVE' : 'RANKABLE',
  };
}
