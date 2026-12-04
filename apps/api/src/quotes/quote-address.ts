import type { Prisma } from '@prisma/client';
import {
  type AddressGate,
  type CarrierAddressIds,
  type CarrierAddressReader,
  gateAddress,
} from '../carrier-address-mapping/carrier-address-gate';
import type { QuoteAccount } from './carrier-quote-client';
import type { AccountQuoteResult } from './quote-fanout';
import type { LiveQuoteRequest } from './quote-input';

/** The carrier's identifiers for both ends of one quote request (FEAT-ADR-02 D10). */
export interface QuoteAddressIds {
  origin: CarrierAddressIds;
  destination: CarrierAddressIds;
}

/** Why a carrier is not asked: the availability and reason its accounts answer with. */
export type QuoteAddressRefusal = Pick<AccountQuoteResult, 'availability' | 'reason_code'>;

export type QuoteAddress = { ids: QuoteAddressIds } | { refusal: QuoteAddressRefusal };

/**
 * A missing version is a deployment gap, like a missing adapter: UNKNOWN_ERROR, never UNSUPPORTED
 * (BR-AVL-02). A code the effective version does not map is a definite answer for this address:
 * UNSUPPORTED, naming the end and the first unmapped level.
 */
export function quoteRefusal(
  side: 'ORIGIN' | 'DESTINATION',
  gate: Extract<AddressGate, { mapped: false }>
): QuoteAddressRefusal {
  if (gate.reason === 'NO_EFFECTIVE_VERSION')
    return { availability: 'UNKNOWN_ERROR', reason_code: 'ADDRESS_MAPPING_UNAVAILABLE' } as const;
  const what =
    gate.reason === 'CODE_NOT_MAPPED' && gate.level ? `${gate.level}_NOT_MAPPED` : 'NOT_CONFIRMED';
  return { availability: 'UNSUPPORTED', reason_code: `${side}_${what}` } as const;
}

/**
 * Resolves origin and destination once per carrier of the eligible accounts, at the request's
 * receipt instant, on the eligibility transaction (D10). The destination is read only when the
 * origin passed, so the reason names the first end that failed.
 */
export async function quoteAddresses(
  read: CarrierAddressReader,
  tx: Prisma.TransactionClient,
  accounts: readonly QuoteAccount[],
  request: LiveQuoteRequest,
  at: Date
): Promise<Map<string, QuoteAddress>> {
  const byCarrier = new Map<string, QuoteAddress>();
  for (const carrier of new Set(accounts.map((a) => a.carrier_code))) {
    const origin = await gateAddress(read, tx, carrier, request.origin, at);
    if (!origin.mapped) {
      byCarrier.set(carrier, { refusal: quoteRefusal('ORIGIN', origin) });
      continue;
    }
    const destination = await gateAddress(read, tx, carrier, request.destination, at);
    byCarrier.set(
      carrier,
      destination.mapped
        ? { ids: { origin: origin.ids, destination: destination.ids } }
        : { refusal: quoteRefusal('DESTINATION', destination) }
    );
  }
  return byCarrier;
}
