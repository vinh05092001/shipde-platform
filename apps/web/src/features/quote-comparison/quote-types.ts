import type { NormalizedQuoteOption } from '@/features/live-quotes/normalized-quote';
import type { QuoteFacts } from './quote-facts';
export type QuoteBadge = 'CHEAPEST' | 'FASTEST' | 'BALANCED';
export type QuoteCarrier = 'GHN' | 'GHTK' | 'VIETTEL_POST' | 'JT';
export type LiveQuoteAvailability =
  | 'AVAILABLE'
  | 'UNSUPPORTED'
  | 'UNKNOWN_ERROR'
  | 'ACCOUNT_ACTION_REQUIRED';

export interface QuoteSlaDays {
  min_days: number;
  max_days: number;
}

export interface LiveQuoteOption {
  service_code: string;
  total_fee_vnd: number;
  expires_at: string | null;
  sla_days: QuoteSlaDays | null;
  normalized?: NormalizedQuoteOption;
}

export interface LiveQuoteResult {
  carrier_account_id: string;
  carrier_code: QuoteCarrier;
  availability: LiveQuoteAvailability;
  reason_code: string | null;
  refusal_message?: string;
  latency_ms: number;
  options: LiveQuoteOption[];
}

export interface ComparedQuoteOption extends QuoteFacts {
  carrier_account_id: string;
  carrier_code: QuoteCarrier;
  service_code: string;
  total_fee_vnd: number;
  sla_days: QuoteSlaDays | null;
  expires_at: string | null;
  balanced_score: number | null;
  badges: QuoteBadge[];
  historical_performance: null;
}

export interface QuoteComparisonData {
  results: LiveQuoteResult[];
  truncated: boolean;
  compared_at: string;
  options: ComparedQuoteOption[];
  history: {
    available: false;
    reason_code: 'PERFORMANCE_SOURCE_UNAVAILABLE';
  };
}
