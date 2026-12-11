import type { AppConfig } from '@shipde/config';
import type { GhnClient } from '../ghn/ghn-client';
import type { JtClient } from '../jt/jt-client';
import { type CarrierQuoteClient, UnconfiguredCarrierQuoteClient } from './carrier-quote-client';
import { GhnQuoteClient } from './ghn-quote-client';
import { type CanQuoteJt, JtQuoteClient } from './jt-quote-client';

export function dispatchCarrierQuotes(
  mode: AppConfig['CARRIER_MODE'],
  transport: GhnClient | null,
  jtTransport: JtClient | null = null,
  canQuoteJt?: CanQuoteJt
): CarrierQuoteClient {
  const fallback = new UnconfiguredCarrierQuoteClient();
  if (mode !== 'live') return fallback;
  const ghn = transport && new GhnQuoteClient(transport);
  const jt = jtTransport && canQuoteJt && new JtQuoteClient(jtTransport, canQuoteJt);
  return {
    quote: (account, request, signal, address) => {
      if (account.carrier_code === 'GHN' && ghn)
        return ghn.quote(account, request, signal, address);
      if (account.carrier_code === 'JT' && jt) return jt.quote(account, request, signal, address);
      return fallback.quote();
    },
  };
}
