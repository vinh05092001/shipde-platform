import { GHN_QUOTE_PATH } from '../ghn/ghn-client';
import { JT_FEE_PATH } from '../jt/jt-quote-fee';
import type { QuotedOption } from './carrier-quote-client';
import type { AccountQuoteResult, QuoteReceipt } from './quote-fanout';
import { BALANCED_WEIGHTS, rankQuotes } from './quote-comparison';

const feeEndpoints = {
  GHN: GHN_QUOTE_PATH.fee,
  GHTK: '/services/shipment/fee',
  VIETTEL_POST: 'order/getPrice',
  JT: JT_FEE_PATH,
};

export function compareRouteQuotes(
  results: AccountQuoteResult[],
  nowMs: number,
  receipts: ReadonlyMap<string, QuoteReceipt>
) {
  const compared = rankQuotes(results, nowMs, BALANCED_WEIGHTS, (option, account, quote) => {
    const receipt = receipts.get(account.carrier_account_id);
    if (!receipt) throw new Error('Missing carrier quote receipt');
    return {
      ...option,
      ...handoffEvidence(
        [account.carrier_code, feeEndpoints[account.carrier_code], receipt.environment]
          .filter(Boolean)
          .join(' · '),
        receipt.breakdown ?? quote.normalized,
        receipt.delivery_supported
      ),
      fetched_at: receipt.fetched_at,
    };
  });
  return {
    ...compared,
    results: results.map((result) => {
      const message = receipts.get(result.carrier_account_id)?.refusal_message;
      return message ? { ...result, refusal_message: message } : result;
    }),
  };
}

export function handoffEvidence(
  source: string,
  normalized?: QuotedOption['normalized'],
  deliverySupported?: boolean
) {
  const confirmed = { status: 'CONFIRMED', reason: null, source } as const;
  const unsupported = { status: 'NOT_SUPPORTED', reason: null, source } as const;
  const unknown = { status: 'UNVERIFIED', reason: 'Hãng chỉ xác nhận cả tuyến', source } as const;
  const vat = normalized?.vat.state;
  return {
    handoff: {
      delivery:
        deliverySupported === true
          ? confirmed
          : deliverySupported === false
            ? unsupported
            : unknown,
      pickup: normalized?.pickup_window ? confirmed : unknown,
      dropoff: unknown,
    },
    vat_included: vat === 'INCLUDED' ? true : vat === 'EXCLUDED' ? false : null,
    fees: normalized?.components.map(({ code, amount_vnd }) => ({ code, amount_vnd })) ?? [],
  };
}
