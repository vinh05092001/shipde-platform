import type { AppConfig } from '@shipde/config';
import type { GhtkClient } from '../ghtk/ghtk-client';
import type { GhnClient } from '../ghn/ghn-client';
import type { JtClient } from '../jt/jt-client';
import { type CarrierQuoteClient, UnconfiguredCarrierQuoteClient } from './carrier-quote-client';
import { GhnQuoteClient } from './ghn-quote-client';
import { GhtkQuoteClient } from './ghtk-quote-client';
import { type CanQuoteJt, JtQuoteClient } from './jt-quote-client';

/** Live transports for carriers other than GHN; each is optional and quoted independently. */
export type OtherCarrierTransports = {
  ghtk?: GhtkClient | null;
  jt?: JtClient | null;
  canQuoteJt?: CanQuoteJt;
};

export function dispatchCarrierQuotes(
  mode: AppConfig['CARRIER_MODE'],
  transport: GhnClient | null,
  others: OtherCarrierTransports = {}
): CarrierQuoteClient {
  const fallback = new UnconfiguredCarrierQuoteClient();
  if (mode !== 'live') return fallback;
  const clients: Partial<Record<string, Pick<CarrierQuoteClient, 'quote'>>> = {
    GHN: transport ? new GhnQuoteClient(transport) : undefined,
    GHTK: others.ghtk ? new GhtkQuoteClient(others.ghtk) : undefined,
    JT:
      others.jt && others.canQuoteJt ? new JtQuoteClient(others.jt, others.canQuoteJt) : undefined,
  };
  return {
    quote: (account, request, signal, address) => {
      const client = clients[account.carrier_code];
      return client ? client.quote(account, request, signal, address) : fallback.quote();
    },
  };
}
