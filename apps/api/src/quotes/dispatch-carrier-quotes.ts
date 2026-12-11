import type { AppConfig } from '@shipde/config';
import type { GhtkClient } from '../ghtk/ghtk-client';
import type { GhnClient } from '../ghn/ghn-client';
import { type CarrierQuoteClient, UnconfiguredCarrierQuoteClient } from './carrier-quote-client';
import { GhnQuoteClient } from './ghn-quote-client';
import { GhtkQuoteClient } from './ghtk-quote-client';

export function dispatchCarrierQuotes(
  mode: AppConfig['CARRIER_MODE'],
  transport: GhnClient | null,
  ghtkTransport: GhtkClient | null = null
): CarrierQuoteClient {
  const fallback = new UnconfiguredCarrierQuoteClient();
  if (mode !== 'live') return fallback;
  const ghn = transport && new GhnQuoteClient(transport);
  const ghtk = ghtkTransport && new GhtkQuoteClient(ghtkTransport);
  return {
    quote: (account, request, signal, address) => {
      const client =
        account.carrier_code === 'GHN' ? ghn : account.carrier_code === 'GHTK' ? ghtk : null;
      return client ? client.quote(account, request, signal, address) : fallback.quote();
    },
  };
}
