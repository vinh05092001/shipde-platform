import type { AppConfig } from '@shipde/config';
import type { GhnClient } from '../ghn/ghn-client';
import { type CarrierQuoteClient, UnconfiguredCarrierQuoteClient } from './carrier-quote-client';
import { GhnQuoteClient } from './ghn-quote-client';

export function dispatchCarrierQuotes(
  mode: AppConfig['CARRIER_MODE'],
  transport: GhnClient | null
): CarrierQuoteClient {
  const fallback = new UnconfiguredCarrierQuoteClient();
  if (mode !== 'live' || !transport) return fallback;
  const ghn = new GhnQuoteClient(transport);
  return {
    quote: (account, request, signal, address) =>
      account.carrier_code === 'GHN'
        ? ghn.quote(account, request, signal, address)
        : fallback.quote(),
  };
}
