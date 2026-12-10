import { sessionFetch as fetch } from '@/lib/session-transport';
import type { CarrierStatementImport, CarrierStatementImportSummary } from '@shipde/contracts';
import {
  closed,
  correlationOf,
  decodeStatementImport,
  fieldCodes,
  isBatch,
  isInt,
  isObject,
  isTime,
  isUuid,
  oneOf,
  SHA256,
} from './statement-upload-api';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
const PATH = '/api/v1/carrier-statements/imports';
export const HISTORY_PAGE = 20;

export type ReadFailureKind = 'session' | 'forbidden' | 'not-found' | 'invalid' | 'unknown';
export interface ReadFailure {
  ok: false;
  kind: ReadFailureKind;
  /** `field:code` pairs of a 400, well-formed codes only; never server text. */
  fields: string[];
  correlationId: string | null;
}
export type ReadResult<T> = { ok: true; data: T; correlationId: string | null } | ReadFailure;
export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

const SUMMARY_KEYS =
  'id carrier_account_id revision status file_name file_size_bytes file_sha256 mapping_version normalization_version line_count error_line_count warning_line_count batches created_by created_at'.split(
    ' '
  );
/** D35: a closed CarrierStatementImportSummary (the list item; no issues). */
export function decodeImportSummary(v: unknown): CarrierStatementImportSummary | null {
  if (!isObject(v) || !closed(v, SUMMARY_KEYS)) return null;
  const shaped =
    isUuid(v.id) &&
    isUuid(v.carrier_account_id) &&
    isInt(v.revision, 1) &&
    oneOf(v.status, ['STAGED', 'BLOCKED']) &&
    typeof v.file_name === 'string' &&
    isInt(v.file_size_bytes, 1) &&
    typeof v.file_sha256 === 'string' &&
    SHA256.test(v.file_sha256) &&
    isInt(v.mapping_version, 1) &&
    isInt(v.normalization_version, 1) &&
    isInt(v.line_count, 1) &&
    isInt(v.error_line_count, 0) &&
    isInt(v.warning_line_count, 0) &&
    (v.error_line_count as number) + (v.warning_line_count as number) <= (v.line_count as number) &&
    Array.isArray(v.batches) &&
    v.batches.every(isBatch) &&
    isUuid(v.created_by) &&
    isTime(v.created_at);
  return shaped ? (v as unknown as CarrierStatementImportSummary) : null;
}

function page<T>(json: unknown, decode: (v: unknown) => T | null): Page<T> | null {
  if (!isObject(json) || !closed(json, ['data', 'meta']) || !isObject(json.meta)) return null;
  const data = json.data;
  if (!isObject(data) || !closed(data, ['items', 'next_cursor'])) return null;
  if (!Array.isArray(data.items)) return null;
  if (data.next_cursor !== null && typeof data.next_cursor !== 'string') return null;
  const items = data.items.map(decode);
  if (items.some((item) => item === null)) return null;
  return { items: items as T[], nextCursor: data.next_cursor as string | null };
}

const fail = (kind: ReadFailureKind, correlationId: string | null, fields: string[] = []) =>
  ({ ok: false, kind, fields, correlationId }) as const;

/** One A2 GET (D37): fixed failure kinds; anything outside the contract is `unknown`. */
async function read<T>(
  token: string,
  target: string,
  decode: (json: unknown) => T | null
): Promise<ReadResult<T>> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${PATH}${target}`, {
      method: 'GET',
      cache: 'no-store',
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
    });
  } catch {
    return fail('unknown', null);
  }
  const json: unknown = await res.json().catch(() => null);
  const correlationId = correlationOf(res, json);
  if (res.status === 401) return fail('session', correlationId);
  if (res.status === 403) return fail('forbidden', correlationId);
  if (res.status === 404) return fail('not-found', correlationId);
  if (res.status === 400) return fail('invalid', correlationId, fieldCodes(json));
  const data = res.status === 200 ? decode(json) : null;
  return data === null ? fail('unknown', correlationId) : { ok: true, data, correlationId };
}

const query = (pairs: [string, string | null][]) =>
  `?${pairs
    .filter((pair): pair is [string, string] => pair[1] !== null)
    .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
    .join('&')}`;

/** `GET /imports?carrier_account_id=` (A2), newest revision first (D35). */
export function listImports(token: string, accountId: string, cursor: string | null) {
  const target = query([
    ['carrier_account_id', accountId],
    ['limit', String(HISTORY_PAGE)],
    ['cursor', cursor],
  ]);
  return read(token, target, (json) => page(json, decodeImportSummary));
}

/** Whether a statement import exists: 404 or a malformed id (400) is `missing`; else unknown. */
export async function checkStatementImport(
  token: string,
  importId: string
): Promise<'found' | 'missing' | 'unknown'> {
  const res = await getImport(token, importId);
  if (res.ok) return 'found';
  return res.kind === 'not-found' || res.kind === 'invalid' ? 'missing' : 'unknown';
}

/** `GET /imports/{import_id}` (A2): exactly the upload's answer, decoded as B1 does. */
export function getImport(token: string, importId: string) {
  return read<CarrierStatementImport>(token, `/${encodeURIComponent(importId)}`, (json) =>
    isObject(json) && isObject(json.meta) && closed(json, ['data', 'meta'])
      ? decodeStatementImport(json.data)
      : null
  );
}
