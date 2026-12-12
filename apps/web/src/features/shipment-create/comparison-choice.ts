import { readBrowserSession } from '@/lib/session-transport';
import { sessionKey } from '../shipment-drafts/frozen-store';

export function comparisonSearch(search: string) {
  const query = new URLSearchParams(search);
  if (!query.has('carrier_account_id') && !query.has('handoff') && !query.has('service_code'))
    return '';
  for (const key of [...query.keys()])
    if (!['carrier_account_id', 'handoff', 'service_code', 'compared_at'].includes(key))
      query.delete(key);
  return '?' + query.toString();
}

// Only the tab that received the comparison stores its price. The link carries its receipt time.
export function priceKey(account: string, service: string, at: string) {
  return JSON.stringify([
    'quote-comparison',
    sessionKey(readBrowserSession() ?? ''),
    account,
    service,
    at,
  ]);
}
export function comparedPrice(raw: string | null) {
  if (raw === null || !/^\d+$/.test(raw)) return null;
  const price = Number(raw);
  return Number.isSafeInteger(price) ? price : null;
}
type Query = Record<string, string | string[] | undefined>;
type Handoff = 'any' | 'pickup' | 'dropoff';
export type ComparisonChoice =
  | { kind: 'invalid' }
  | { kind: 'selected'; account: string; service: string; handoff: Handoff; comparedAt?: string };

export function comparisonChoice(query: Query): ComparisonChoice | null {
  const { carrier_account_id, service_code, handoff } = query;
  if ([carrier_account_id, service_code, handoff].every((v) => v === undefined)) return null;
  if (
    typeof carrier_account_id !== 'string' ||
    !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(carrier_account_id) ||
    typeof service_code !== 'string' ||
    !/^[a-z\d_-]{1,32}$/i.test(service_code) ||
    (handoff !== 'any' && handoff !== 'pickup' && handoff !== 'dropoff')
  )
    return { kind: 'invalid' };
  return {
    kind: 'selected',
    account: carrier_account_id.toLowerCase(),
    service: service_code,
    handoff,
    ...(typeof query.compared_at === 'string' &&
      Number.isFinite(Date.parse(query.compared_at)) && { comparedAt: query.compared_at }),
  };
}
