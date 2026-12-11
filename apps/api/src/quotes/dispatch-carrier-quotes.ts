import type { AppConfig } from '@shipde/config';
import type { GhnClient } from '../ghn/ghn-client';
import type { ViettelPostClient } from '../viettel-post/viettel-client';
import { type CarrierQuoteClient, UnconfiguredCarrierQuoteClient } from './carrier-quote-client';
import { GhnQuoteClient } from './ghn-quote-client';
import { ViettelQuoteClient } from './viettel-quote-client';

export function dispatchCarrierQuotes(
  mode: AppConfig['CARRIER_MODE'],
  transport: GhnClient | null,
  viettel: ViettelPostClient | null = null
): CarrierQuoteClient {
  const fallback = new UnconfiguredCarrierQuoteClient();
  if (mode !== 'live') return fallback;
  const ghn = transport && new GhnQuoteClient(transport);
  const vtp = viettel && new ViettelQuoteClient(viettel);
  return {
    quote(account, request, signal, address) {
      if (account.carrier_code === 'GHN' && ghn)
        return ghn.quote(account, request, signal, address);
      if (account.carrier_code === 'VIETTEL_POST' && vtp)
        return vtp.quote(account, request, signal, address);
      return fallback.quote();
    },
  };
}
