import { CARRIERS, isObject, isUuid } from '@/features/claim-policies/claim-policies-api';
import { CARRIER_LABEL } from '@/features/claim-policies/labels';
import { sessionRequest, type SessionOwner } from '@/features/claim-policies/session-request';
import { correlationOf } from './settlement-policies-api';

/** One bounded read; an account beyond it keeps its id (D18). */
export const NAMES_PAGE_SIZE = 200;
const PATH = `/api/v1/carrier-accounts?page=1&page_size=${NAMES_PAGE_SIZE}`;

export interface AccountName {
  id: string;
  label: string;
}

/** Carrier, alias and the id tail, so two accounts with one alias stay distinct (D18). */
export function accountLabel(carrier: string, alias: string, id: string) {
  const name = CARRIER_LABEL[carrier as keyof typeof CARRIER_LABEL] ?? carrier;
  return `${name} · ${alias} · …${id.slice(-6)}`;
}

/** Strict read of the fields used; any other shape gives no names at all, never a partial list. */
export function decodeAccountNames(body: unknown): AccountName[] | null {
  if (!isObject(body) || !Array.isArray(body.data)) return null;
  const names: AccountName[] = [];
  for (const row of body.data) {
    if (!isObject(row) || !isUuid(row.id) || typeof row.alias !== 'string') return null;
    if (!(CARRIERS as readonly unknown[]).includes(row.carrier_code)) return null;
    const id = (row.id as string).toLowerCase();
    names.push({ id, label: accountLabel(row.carrier_code as string, row.alias, id) });
  }
  return names;
}

export type NamesAnswer =
  | { kind: 'names'; names: AccountName[] }
  | { kind: 'none' }
  | { kind: 'session'; correlationId: string };

/**
 * Best-effort names from FEAT-CAR-02's list (needs `iam:connect_observe_token`, D18). Anything but
 * a decodable 200 is `none`, so the screen keeps ids; only a 401 for the stored session signs out.
 */
export async function loadAccountNames(
  owner: SessionOwner | null,
  signal: AbortSignal
): Promise<NamesAnswer> {
  try {
    const answer = await sessionRequest(owner, PATH, { signal });
    if (answer.outcome === 'expired')
      return { kind: 'session', correlationId: correlationOf(answer) };
    const names = answer.status === 200 ? decodeAccountNames(answer.body) : null;
    return names ? { kind: 'names', names } : { kind: 'none' };
  } catch (error) {
    if (signal.aborted) throw error;
    return { kind: 'none' };
  }
}
