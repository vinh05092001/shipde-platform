import { sessionFetch as fetch } from '@/lib/session-transport';
import type { ReturnEvidenceItem } from './evidence-read-api';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

export const MAX_BULK_DELETE_IDS = 100;

export const BULK_DELETE_ERROR_CODES = [
  'VALIDATION_ERROR',
  'ATTACHMENT_NOT_FOUND',
  'SCOPE_FORBIDDEN',
  'FORBIDDEN',
  'SESSION_INVALID',
  'ATTACHMENT_DELETE_PENDING',
  'STORAGE_UNAVAILABLE',
  'SERVICE_UNAVAILABLE',
  'INTERNAL_ERROR',
] as const;

export type BulkDeleteErrorCode = (typeof BULK_DELETE_ERROR_CODES)[number];

const BULK_DELETE_ERROR_CODE_SET: ReadonlySet<string> = new Set(BULK_DELETE_ERROR_CODES);

export interface SingleDeleteResult {
  id: string;
  status: 'DELETED';
  correlationId: string;
}

export type BulkDeleteItemOutcome =
  | { id: string; status: 'DELETED' }
  | { id: string; status: 'FAILED'; errorCode: BulkDeleteErrorCode; retryable: boolean };

export interface BulkDeleteResult {
  succeededIds: string[];
  failedIds: string[];
  results: BulkDeleteItemOutcome[];
  correlationId: string;
}

export type EvidenceDeleteFailure =
  | 'unauthenticated'
  | 'forbidden'
  | 'scope_forbidden'
  | 'not_found'
  | 'delete_pending'
  | 'confirmation_required'
  | 'rejected'
  | 'storage_unavailable'
  | 'unknown';

/** Carries only a fixed failure kind and safe lookup code. Server error text is never shown. */
export class EvidenceDeleteError extends Error {
  constructor(
    readonly kind: EvidenceDeleteFailure,
    readonly correlationId: string
  ) {
    super(kind);
    this.name = 'EvidenceDeleteError';
  }
}

/** True when transport or response integrity is unknown and requires list refresh/reconciliation before any further destructive attempt. */
export function requiresReconciliation(error: EvidenceDeleteError): boolean {
  return error.kind === 'unknown';
}

type Json = Record<string, unknown>;
const isRecord = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const hasExactly = (value: unknown, keys: readonly string[]): value is Json =>
  isRecord(value) &&
  Object.keys(value).length === keys.length &&
  keys.every((key) => Object.hasOwn(value, key));

const SAFE_ID = /^[A-Za-z0-9._:-]{1,128}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function clientFallbackId(): string {
  return `web-${hex(crypto.getRandomValues(new Uint8Array(12)))}`;
}

function correlationOf(body: unknown, response: Response, fallback: string): string {
  const meta = isRecord(body) && isRecord(body.meta) ? body.meta : null;
  if (typeof meta?.correlation_id === 'string' && SAFE_ID.test(meta.correlation_id)) {
    return meta.correlation_id;
  }
  const fromHeader = response.headers.get('x-correlation-id');
  return fromHeader && SAFE_ID.test(fromHeader) ? fromHeader : fallback;
}

function errorCodeOf(body: unknown): string | null {
  const error = isRecord(body) && isRecord(body.error) ? body.error : null;
  return typeof error?.code === 'string' ? error.code : null;
}

function isBulkDeleteErrorCode(value: unknown): value is BulkDeleteErrorCode {
  return typeof value === 'string' && BULK_DELETE_ERROR_CODE_SET.has(value);
}

function classifySingleFailure(
  status: number,
  body: unknown,
  correlationId: string
): EvidenceDeleteError {
  const code = errorCodeOf(body);
  if (status === 401) return new EvidenceDeleteError('unauthenticated', correlationId);
  if (status === 403) {
    return new EvidenceDeleteError(
      code === 'SCOPE_FORBIDDEN' ? 'scope_forbidden' : 'forbidden',
      correlationId
    );
  }
  if (status === 404) return new EvidenceDeleteError('not_found', correlationId);
  if (status === 409) {
    return new EvidenceDeleteError(
      code === 'ATTACHMENT_DELETE_PENDING' ? 'delete_pending' : 'unknown',
      correlationId
    );
  }
  if (status === 400) {
    return new EvidenceDeleteError(
      code === 'CONFIRMATION_REQUIRED' ? 'confirmation_required' : 'rejected',
      correlationId
    );
  }
  if (status === 413) return new EvidenceDeleteError('rejected', correlationId);
  if (status === 503 && code === 'STORAGE_UNAVAILABLE') {
    return new EvidenceDeleteError('storage_unavailable', correlationId);
  }
  return new EvidenceDeleteError('unknown', correlationId);
}

function classifyBulkFailure(
  status: number,
  body: unknown,
  correlationId: string
): EvidenceDeleteError {
  const code = errorCodeOf(body);
  if (status === 401) return new EvidenceDeleteError('unauthenticated', correlationId);
  if (status === 403) return new EvidenceDeleteError('forbidden', correlationId);
  if (status === 400) {
    return new EvidenceDeleteError(
      code === 'CONFIRMATION_REQUIRED' ? 'confirmation_required' : 'rejected',
      correlationId
    );
  }
  if (status === 413) return new EvidenceDeleteError('rejected', correlationId);
  return new EvidenceDeleteError('unknown', correlationId);
}

/**
 * DELETE /api/v1/attachments/{id} with explicit literal { confirm: true }.
 * Validates the exact requested ID and DELETED status; any mismatch or transport uncertainty
 * throws EvidenceDeleteError('unknown') so the caller reconciles before further deletes.
 */
export function deleteReturnEvidence(
  token: string,
  id: string,
  confirm: true,
  signal: AbortSignal
): Promise<SingleDeleteResult> {
  return deleteEvidence(token, null, id, confirm, signal);
}

export function deleteClaimAttachment(
  token: string,
  claimId: string,
  id: string,
  confirm: true,
  signal: AbortSignal
): Promise<SingleDeleteResult> {
  return deleteEvidence(token, claimId, id, confirm, signal);
}

async function deleteEvidence(
  token: string,
  claimId: string | null,
  id: string,
  confirm: true,
  signal: AbortSignal
): Promise<SingleDeleteResult> {
  const fallback = clientFallbackId();
  if (confirm !== true) {
    throw new EvidenceDeleteError('confirmation_required', fallback);
  }
  if (typeof id !== 'string' || !UUID.test(id) || (claimId !== null && !UUID.test(claimId))) {
    throw new EvidenceDeleteError('rejected', fallback);
  }

  const prefix = claimId === null ? '' : `/claims/${encodeURIComponent(claimId)}`;
  let response: Response;
  try {
    response = await fetch(`${API_BASE}/api/v1${prefix}/attachments/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      cache: 'no-store',
      signal,
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ confirm: true }),
    });
  } catch (error) {
    if (signal.aborted) throw error;
    throw new EvidenceDeleteError('unknown', fallback);
  }

  const body: unknown = await response.json().catch(() => null);
  if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
  const correlationId = correlationOf(body, response, fallback);

  if (response.status !== 200) {
    if (response.ok) throw new EvidenceDeleteError('unknown', correlationId);
    throw classifySingleFailure(response.status, body, correlationId);
  }

  if (!hasExactly(body, ['success', 'data', 'meta']) || body.success !== true) {
    throw new EvidenceDeleteError('unknown', correlationId);
  }
  const { data, meta } = body;
  if (
    !hasExactly(meta, ['correlation_id']) ||
    typeof meta.correlation_id !== 'string' ||
    !SAFE_ID.test(meta.correlation_id) ||
    !hasExactly(data, ['id', 'status']) ||
    typeof data.id !== 'string' ||
    !UUID.test(data.id) ||
    data.status !== 'DELETED' ||
    data.id.toLowerCase() !== id.toLowerCase()
  ) {
    throw new EvidenceDeleteError('unknown', correlationId);
  }

  return {
    id: data.id,
    status: 'DELETED',
    correlationId: meta.correlation_id,
  };
}

/**
 * POST /api/v1/attachments/bulk-delete with explicit literal { confirm: true, ids }.
 * Strictly validates that results match the exact requested IDs in order, use allowlisted
 * error codes only, and partition identically with succeeded_ids and failed_ids.
 */
export async function bulkDeleteReturnEvidence(
  token: string,
  ids: readonly string[],
  confirm: true,
  signal: AbortSignal
): Promise<BulkDeleteResult> {
  const fallback = clientFallbackId();
  if (confirm !== true) {
    throw new EvidenceDeleteError('confirmation_required', fallback);
  }
  if (!Array.isArray(ids) || ids.length < 1 || ids.length > MAX_BULK_DELETE_IDS) {
    throw new EvidenceDeleteError('rejected', fallback);
  }
  const seen = new Set<string>();
  const normalizedIds: string[] = [];
  for (const id of ids) {
    if (typeof id !== 'string' || !UUID.test(id)) {
      throw new EvidenceDeleteError('rejected', fallback);
    }
    const canonical = id.toLowerCase();
    if (seen.has(canonical)) {
      throw new EvidenceDeleteError('rejected', fallback);
    }
    seen.add(canonical);
    normalizedIds.push(id);
  }

  let response: Response;
  try {
    response = await fetch(`${API_BASE}/api/v1/attachments/bulk-delete`, {
      method: 'POST',
      cache: 'no-store',
      signal,
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ confirm: true, ids: normalizedIds }),
    });
  } catch (error) {
    if (signal.aborted) throw error;
    throw new EvidenceDeleteError('unknown', fallback);
  }

  const body: unknown = await response.json().catch(() => null);
  if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
  const correlationId = correlationOf(body, response, fallback);

  if (response.status !== 200) {
    if (response.ok) throw new EvidenceDeleteError('unknown', correlationId);
    throw classifyBulkFailure(response.status, body, correlationId);
  }

  if (!hasExactly(body, ['success', 'data', 'meta']) || body.success !== true) {
    throw new EvidenceDeleteError('unknown', correlationId);
  }
  const { data, meta } = body;
  if (
    !hasExactly(meta, ['correlation_id']) ||
    typeof meta.correlation_id !== 'string' ||
    !SAFE_ID.test(meta.correlation_id) ||
    !hasExactly(data, ['succeeded_ids', 'failed_ids', 'results']) ||
    !Array.isArray(data.succeeded_ids) ||
    !Array.isArray(data.failed_ids) ||
    !Array.isArray(data.results) ||
    data.results.length !== normalizedIds.length
  ) {
    throw new EvidenceDeleteError('unknown', correlationId);
  }

  const expectedSucceeded: string[] = [];
  const expectedFailed: string[] = [];
  const results: BulkDeleteItemOutcome[] = [];

  for (let i = 0; i < normalizedIds.length; i += 1) {
    const requestedId = normalizedIds[i];
    const entry = data.results[i];
    if (!isRecord(entry) || entry.id !== requestedId) {
      throw new EvidenceDeleteError('unknown', meta.correlation_id);
    }
    if (entry.status === 'DELETED') {
      if (!hasExactly(entry, ['id', 'status'])) {
        throw new EvidenceDeleteError('unknown', meta.correlation_id);
      }
      expectedSucceeded.push(requestedId);
      results.push({ id: requestedId, status: 'DELETED' });
    } else if (entry.status === 'FAILED') {
      if (
        !hasExactly(entry, ['id', 'status', 'error_code', 'retryable']) ||
        !isBulkDeleteErrorCode(entry.error_code) ||
        typeof entry.retryable !== 'boolean'
      ) {
        throw new EvidenceDeleteError('unknown', meta.correlation_id);
      }
      expectedFailed.push(requestedId);
      results.push({
        id: requestedId,
        status: 'FAILED',
        errorCode: entry.error_code,
        retryable: entry.retryable,
      });
    } else {
      throw new EvidenceDeleteError('unknown', meta.correlation_id);
    }
  }

  if (
    data.succeeded_ids.length !== expectedSucceeded.length ||
    data.failed_ids.length !== expectedFailed.length ||
    data.succeeded_ids.some((id, idx) => id !== expectedSucceeded[idx]) ||
    data.failed_ids.some((id, idx) => id !== expectedFailed[idx])
  ) {
    throw new EvidenceDeleteError('unknown', meta.correlation_id);
  }

  return {
    succeededIds: expectedSucceeded,
    failedIds: expectedFailed,
    results,
    correlationId: meta.correlation_id,
  };
}

/** Keeps only IDs belonging to the currently displayed page, in page order, deduplicated. */
export function pruneSelectionToPage(
  selectedIds: readonly string[],
  pageItems: readonly Pick<ReturnEvidenceItem, 'id'>[]
): string[] {
  if (selectedIds.length === 0 || pageItems.length === 0) return [];
  const selected = new Set(selectedIds);
  const kept: string[] = [];
  for (const item of pageItems) {
    if (selected.has(item.id)) kept.push(item.id);
  }
  return kept;
}

/** Toggles one ID only if it exists on the current displayed page. */
export function togglePageSelection(
  selectedIds: readonly string[],
  id: string,
  pageItems: readonly Pick<ReturnEvidenceItem, 'id'>[]
): string[] {
  const onPage = pageItems.some((item) => item.id === id);
  if (!onPage) return pruneSelectionToPage(selectedIds, pageItems);
  const next = new Set(pruneSelectionToPage(selectedIds, pageItems));
  if (next.has(id)) {
    next.delete(id);
  } else if (next.size < MAX_BULK_DELETE_IDS) {
    next.add(id);
  }
  return pageItems.filter((item) => next.has(item.id)).map((item) => item.id);
}

/** Selects all displayed page items (up to MAX_BULK_DELETE_IDS), or clears if all are selected. */
export function toggleAllPageSelection(
  selectedIds: readonly string[],
  pageItems: readonly Pick<ReturnEvidenceItem, 'id'>[]
): string[] {
  const current = pruneSelectionToPage(selectedIds, pageItems);
  const selectable = pageItems.slice(0, MAX_BULK_DELETE_IDS);
  if (selectable.length === 0) return [];
  if (current.length === selectable.length) return [];
  return selectable.map((item) => item.id);
}

/**
 * Retains only applicable failed IDs after post-delete list refresh:
 * - excludes succeeded IDs,
 * - excludes non-retryable failures (e.g. SCOPE_FORBIDDEN, FORBIDDEN, ATTACHMENT_NOT_FOUND),
 * - excludes items no longer present on the refreshed displayed page (e.g. moved to PURGING).
 */
export function retainApplicableFailedSelection(
  results: readonly BulkDeleteItemOutcome[],
  refreshedItems: readonly Pick<ReturnEvidenceItem, 'id'>[]
): string[] {
  const retryableFailed = new Set<string>();
  for (const entry of results) {
    if (entry.status === 'FAILED' && entry.retryable) {
      retryableFailed.add(entry.id);
    }
  }
  if (retryableFailed.size === 0 || refreshedItems.length === 0) return [];
  return refreshedItems.filter((item) => retryableFailed.has(item.id)).map((item) => item.id);
}
