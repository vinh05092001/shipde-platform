import { dropOtherSessions, sessionKey } from '../shipment-drafts/frozen-store';
import { isUuid, type FrozenCommand } from './create-api';

/**
 * D17: the create command this tab sent for a draft (its Idempotency-Key and exact body) survives a
 * page reload in the same tab and session. Keyed like the FEAT-SHP-01 frozen save: a hash of the
 * bearer token (never the token) and the draft id, so it is never resent under another session.
 */
const PREFIX = 'shipde.create-command.v1:';
const KEY = /^[A-Za-z0-9_-]{16,128}$/;

const keyOf = (token: string, id: string) => `${PREFIX}${sessionKey(token)}:${id.toLowerCase()}`;
const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** Restore the exact booked version, account and optional quote evidence on replay. */
function decode(raw: string): FrozenCommand | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || Object.keys(parsed).length !== 2) return null;
  const { key, body } = parsed;
  if (typeof key !== 'string' || !KEY.test(key)) return null;
  if (
    !isRecord(body) ||
    Object.keys(body).some(
      (k) => !['version', 'carrier_account_id', 'quote_snapshot_id'].includes(k)
    )
  )
    return null;
  const { version, carrier_account_id } = body;
  if (!Number.isSafeInteger(version) || (version as number) < 1) return null;
  if (!isUuid(carrier_account_id)) return null;
  if ('quote_snapshot_id' in body && !isUuid(body.quote_snapshot_id)) return null;
  return {
    key,
    body: {
      version: version as number,
      carrier_account_id,
      ...(isUuid(body.quote_snapshot_id) && { quote_snapshot_id: body.quote_snapshot_id }),
    },
  };
}

function storage(): Storage | null {
  try {
    return typeof sessionStorage === 'undefined' ? null : sessionStorage;
  } catch {
    return null;
  }
}

/** The command this session sent for this draft; a malformed entry is removed. */
export function readCommand(token: string, id: string, store = storage()): FrozenCommand | null {
  if (!store) return null;
  try {
    const raw = store.getItem(keyOf(token, id));
    if (raw === null) return null;
    const frozen = decode(raw);
    if (!frozen) store.removeItem(keyOf(token, id));
    return frozen;
  } catch {
    return null;
  }
}

/**
 * Keeps (or with null, ends) the command of this session for this draft. False when storage
 * refused: a first send must then not leave, because a reload would forget its key (fail closed).
 */
export function writeCommand(
  token: string,
  id: string,
  frozen: FrozenCommand | null,
  store = storage()
): boolean {
  if (!store) return false;
  try {
    if (frozen) store.setItem(keyOf(token, id), JSON.stringify(frozen));
    else store.removeItem(keyOf(token, id));
    return true;
  } catch {
    return false;
  }
}

/** Removes the commands of every other session, or with `token` null (signed out) all of them. */
export function dropOtherCommandSessions(token: string | null, store = storage()): void {
  dropOtherSessions(token, store, PREFIX);
}
