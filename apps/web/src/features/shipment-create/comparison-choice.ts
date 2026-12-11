type Query = Record<string, string | string[] | undefined>;
type Handoff = 'any' | 'pickup' | 'dropoff';
export type ComparisonChoice =
  | { kind: 'invalid' }
  | { kind: 'selected'; account: string; service: string; handoff: Handoff };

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
  };
}
