import { isObject } from '@/features/claim-policies/claim-policies-api';
import { CARRIER_LABEL } from '@/features/claim-policies/labels';
import { sessionRequest, type SessionOwner } from '@/features/claim-policies/session-request';
import { decodeAccountOptions, OPTIONS_PATH } from '@/features/carriers/accounts/options-api';
import { correlationOf } from './settlement-policies-api';

export interface AccountName {
  id: string;
  label: string;
}

/** Carrier, alias and the id tail, so two accounts with one alias stay distinct (D18). */
export function accountLabel(carrier: string, alias: string, id: string) {
  const name = CARRIER_LABEL[carrier as keyof typeof CARRIER_LABEL] ?? carrier;
  return `${name} · ${alias} · …${id.slice(-6)}`;
}

/** Strict read of the options rows (one bounded page, D18); any other shape gives no names at all, never a partial list. */
export function decodeAccountNames(body: unknown): AccountName[] | null {
  if (!isObject(body)) return null;
  const rows = decodeAccountOptions(body.data);
  return (
    rows &&
    rows.map((row) => ({ id: row.id, label: accountLabel(row.carrier_code, row.alias, row.id) }))
  );
}

export type NamesAnswer =
  | { kind: 'names'; names: AccountName[] }
  | { kind: 'failed'; forbidden: boolean; correlationId: string | null }
  | { kind: 'session'; correlationId: string };

/**
 * Names from the carrier account options list (any reconciliation role may read it, D18). Anything
 * but a decodable 200 is `failed` with its reference, so the screen says why it keeps ids; only a
 * 401 for the stored session signs out. A replaced session is silent.
 */
export async function loadAccountNames(
  owner: SessionOwner | null,
  signal: AbortSignal
): Promise<NamesAnswer> {
  try {
    const answer = await sessionRequest(owner, OPTIONS_PATH, { signal });
    if (answer.outcome === 'expired')
      return { kind: 'session', correlationId: correlationOf(answer) };
    if (answer.outcome === 'replaced')
      return { kind: 'failed', forbidden: false, correlationId: null };
    const names = answer.status === 200 ? decodeAccountNames(answer.body) : null;
    return names
      ? { kind: 'names', names }
      : { kind: 'failed', forbidden: answer.status === 403, correlationId: correlationOf(answer) };
  } catch (error) {
    if (signal.aborted) throw error;
    return { kind: 'failed', forbidden: false, correlationId: null };
  }
}
