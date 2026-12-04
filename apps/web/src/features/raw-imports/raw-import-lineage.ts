import type { RawImportLineageView, RawImportRevision, RawSourceType } from '@shipde/contracts';
import { clientRequestId } from '@/features/claim-policies/claim-policies-api';
import {
  RawImportApiError,
  SOURCE_TYPES,
  UUID,
  call,
  failureOf,
  isObject,
  isTimestamp,
  metaId,
} from './raw-imports-api';

/** D14: a chain holds at most this many revisions. */
const MAX_REVISIONS = 100;

const hasKeys = (v: Record<string, unknown>, keys: readonly string[]) =>
  Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k));
const isId = (v: unknown): v is string => typeof v === 'string' && UUID.test(v);
const sameId = (a: unknown, b: unknown) =>
  typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();

const REVISION_KEYS = [
  'raw_import_id',
  'revision',
  'supersedes_raw_import_id',
  'superseded_by_raw_import_id',
  'linked_by_user_id',
  'linked_at',
];

/** Revision `index + 1`: the first has no predecessor or link; every later one names the one before. */
function isRevision(v: unknown, index: number, all: unknown[]): v is RawImportRevision {
  if (!isObject(v) || !hasKeys(v, REVISION_KEYS) || !isId(v.raw_import_id)) return false;
  if (v.revision !== index + 1) return false;
  const before = all[index - 1];
  const after = all[index + 1];
  const supersededBy = v.superseded_by_raw_import_id;
  if (
    after === undefined
      ? supersededBy !== null
      : !isObject(after) || !sameId(supersededBy, after.raw_import_id)
  )
    return false;
  if (index === 0)
    return (
      v.supersedes_raw_import_id === null && v.linked_by_user_id === null && v.linked_at === null
    );
  return (
    isObject(before) &&
    sameId(v.supersedes_raw_import_id, before.raw_import_id) &&
    isId(v.linked_by_user_id) &&
    isTimestamp(v.linked_at)
  );
}

/**
 * Strict lineage decode (FEAT-IMP-01 D26): closed key sets, revisions 1..n without a gap, each
 * linked to its neighbours, the current file last, and the requested file at its stated revision.
 */
export function isLineageView(v: unknown, requestedId: string): v is RawImportLineageView {
  if (!isObject(v) || !hasKeys(v, ['raw_import_id', 'revision', 'is_current', 'lineage']))
    return false;
  const lineage = v.lineage;
  if (
    !isObject(lineage) ||
    !hasKeys(lineage, ['lineage_id', 'source_type', 'current_raw_import_id', 'revisions'])
  )
    return false;
  const revisions = lineage.revisions;
  if (!Array.isArray(revisions) || revisions.length < 1 || revisions.length > MAX_REVISIONS)
    return false;
  if (!revisions.every(isRevision)) return false;
  const list = revisions as RawImportRevision[];
  const last = list[list.length - 1];
  const own = list.find((r) => sameId(r.raw_import_id, requestedId));
  return (
    sameId(v.raw_import_id, requestedId) &&
    own !== undefined &&
    v.revision === own.revision &&
    v.is_current === (own === last) &&
    sameId(lineage.lineage_id, list[0].raw_import_id) &&
    sameId(lineage.current_raw_import_id, last.raw_import_id) &&
    SOURCE_TYPES.includes(lineage.source_type as RawSourceType) &&
    new Set(list.map((r) => r.raw_import_id.toLowerCase())).size === list.length
  );
}

const path = (id: string, action: 'lineage' | 'supersede') =>
  `/api/v1/raw-imports/${encodeURIComponent(id)}/${action}`;

/** The revision history of file `id` (D26); any off-contract answer is a retryable failure. */
export async function fetchLineage(
  token: string,
  id: string,
  signal: AbortSignal
): Promise<RawImportLineageView> {
  const { response, body, header } = await call(token, path(id, 'lineage'), { signal });
  if (response.status !== 200) {
    if (response.ok) throw new RawImportApiError('unavailable', metaId(body) || clientRequestId());
    throw failureOf(response.status, token, body, header);
  }
  const data = isObject(body) && metaId(body) ? body.data : null;
  if (!isLineageView(data, id)) {
    throw new RawImportApiError('unavailable', metaId(body) || header || clientRequestId());
  }
  return data;
}

export interface SupersedeOutcome {
  view: RawImportLineageView;
  replayed: boolean;
}

/**
 * Replaces current file `currentId` with `replacementId` (D27). 201 a new link, 200 the exact link
 * replayed; the returned view is the replacement's. Any other answer rejects.
 */
export async function supersedeRawImport(
  token: string,
  currentId: string,
  replacementId: string
): Promise<SupersedeOutcome> {
  const { response, body, header } = await call(token, path(currentId, 'supersede'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ replacement_raw_import_id: replacementId }),
  });
  if (!response.ok) throw failureOf(response.status, token, body, header);
  const data = isObject(body) && metaId(body) ? body.data : null;
  const expected = response.status === 200 ? true : response.status === 201 ? false : null;
  if (expected === null || !isObject(data)) {
    throw new RawImportApiError('unconfirmed', metaId(body) || header || clientRequestId());
  }
  const { replayed, ...view } = data;
  // A 201 is always current (both rows locked in one transaction); a 200 replay may be stale if the chain moved on.
  if (
    replayed !== expected ||
    !isLineageView(view, replacementId) ||
    (!expected && !view.is_current)
  ) {
    throw new RawImportApiError('unconfirmed', metaId(body) || header || clientRequestId());
  }
  return { view, replayed: expected };
}
