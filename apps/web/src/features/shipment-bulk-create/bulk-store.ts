import { isUuid } from '../shipment-create/create-api';
import { dropOtherSessions, sessionKey } from '../shipment-drafts/frozen-store';
import type { BulkRowInput, FrozenBatch } from './bulk-api';

/**
 * D15, D17: the drafts this tab selected for a bulk send and the batch it sent, kept in
 * sessionStorage under a hash of the bearer token (never the token), like the FEAT-SHP-01 frozen
 * save, so neither is read or resent under another session.
 */
const PREFIX = 'shipde.bulk-create.v1:';
export const MAX_ROWS = 100;
const KEY = /^[A-Za-z0-9_-]{16,128}$/;

export interface Selected {
  draft_id: string;
  version: number;
}

const keyOf = (token: string, what: 'selection' | 'batch') =>
  `${PREFIX}${sessionKey(token)}:${what}`;
const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const isVersion = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 1;

function storage(): Storage | null {
  try {
    return typeof sessionStorage === 'undefined' ? null : sessionStorage;
  } catch {
    return null;
  }
}

/** 1 to 100 distinct drafts, each closed; with `account`, each row also carries an account. */
function decodeRows(v: unknown, account: boolean): BulkRowInput[] | null {
  if (!Array.isArray(v) || v.length > MAX_ROWS) return null;
  const size = account ? 3 : 2;
  const ok = v.every(
    (r) =>
      isRecord(r) &&
      Object.keys(r).length === size &&
      isUuid(r.draft_id) &&
      isVersion(r.version) &&
      (!account || isUuid(r.carrier_account_id))
  );
  const ids = ok ? new Set(v.map((r) => (r.draft_id as string).toLowerCase())) : null;
  return ids && ids.size === v.length ? (v as BulkRowInput[]) : null;
}

function decodeBatch(v: unknown): FrozenBatch | null {
  if (!isRecord(v) || Object.keys(v).length !== 3) return null;
  const rows = decodeRows(v.rows, true);
  if (!rows?.length || typeof v.key !== 'string' || !KEY.test(v.key)) return null;
  if (v.jobId !== null && !isUuid(v.jobId)) return null;
  return { key: v.key, rows, jobId: v.jobId };
}

function read<T>(token: string, what: 'selection' | 'batch', decode: (v: unknown) => T | null) {
  const store = storage();
  if (!store) return null;
  try {
    const raw = store.getItem(keyOf(token, what));
    if (raw === null) return null;
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(raw);
    } catch {
      // malformed: removed below
    }
    const value = decode(parsed);
    if (value === null) store.removeItem(keyOf(token, what));
    return value;
  } catch {
    return null;
  }
}

/** False when storage refused, so the caller must not act as if it was kept (fail closed). */
function write(token: string, what: 'selection' | 'batch', value: unknown | null): boolean {
  const store = storage();
  if (!store) return false;
  try {
    if (value === null) store.removeItem(keyOf(token, what));
    else store.setItem(keyOf(token, what), JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

export const readSelection = (token: string): Selected[] =>
  read(token, 'selection', (v) => decodeRows(v, false)) ?? [];
export const writeSelection = (token: string, rows: Selected[]) =>
  write(token, 'selection', rows.length ? rows : null);
export const readBatch = (token: string) => read(token, 'batch', decodeBatch);
export const writeBatch = (token: string, batch: FrozenBatch | null) =>
  write(token, 'batch', batch);

/** Removes the selection and batch of every other session, or with null (signed out) all. */
export function dropOtherBulkSessions(token: string | null): void {
  dropOtherSessions(token, storage(), PREFIX);
}
