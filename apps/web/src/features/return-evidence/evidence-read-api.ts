import { sessionFetch as fetch } from '@/lib/session-transport';
import type { operations } from '@shipde/contracts';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

export const DEFAULT_PAGE_SIZE = 20;
const READABLE_SCANS = new Set(['HEURISTIC_PASSED', 'CLEAN']);
const ALLOWED_BINARY_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'application/pdf',
  'text/csv',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
]);

export type ReturnEvidenceClearance = 'cleared' | 'uncleared' | 'quarantined';

/**
 * Operator-relevant return evidence metadata only.
 * Internal fields (`storage_key`, `merchant_id`, `uploaded_by`, `branch_id`, `warehouse_id`) are
 * validated on decode and intentionally stripped so they can never leak into the UI or URLs.
 */
export interface ReturnEvidenceItem {
  id: string;
  fileName: string;
  fileSize: number;
  mimeType: string;
  checksum: string;
  entityId: string | null;
  retentionDays: number | null;
  expiresAt: string | null;
  createdAt: string;
  updatedAt: string;
  scanStatus: string | null;
  clearance: ReturnEvidenceClearance;
}

export interface ReturnEvidenceListPage {
  items: ReturnEvidenceItem[];
  total: number;
  page: number;
  pageSize: number;
  correlationId: string;
}

export interface ReturnEvidenceDetail {
  item: ReturnEvidenceItem;
  correlationId: string;
}

export interface ReturnEvidenceDownload {
  blob: Blob;
  fileName: string;
  mimeType: string;
  size: number;
  correlationId: string;
}

export type EvidenceReadFailure =
  | 'unauthenticated'
  | 'forbidden'
  | 'scope_forbidden'
  | 'not_found'
  | 'not_cleared'
  | 'rejected'
  | 'integrity_failed'
  | 'storage_unavailable'
  | 'unexpected_json'
  | 'unavailable';

/** Carries only a fixed failure kind and safe lookup code. Server error text is never shown. */
export class EvidenceReadError extends Error {
  constructor(
    readonly kind: EvidenceReadFailure,
    readonly correlationId: string
  ) {
    super(kind);
    this.name = 'EvidenceReadError';
  }
}

type Json = Record<string, unknown>;
export type BrowsableEvidenceType = 'STATEMENT' | 'DISCREPANCY';
type ScopedEvidence = { type: 'CLAIM' | BrowsableEvidenceType; id: string; merchantId: string };
const isRecord = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const hasExactly = (value: unknown, keys: readonly string[]): value is Json =>
  isRecord(value) &&
  Object.keys(value).length === keys.length &&
  keys.every((key) => Object.hasOwn(value, key));
const isIso = (value: unknown): value is string =>
  typeof value === 'string' &&
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/.test(value) &&
  !Number.isNaN(Date.parse(value));
const isNullableString = (value: unknown) => value === null || typeof value === 'string';

const SAFE_ID = /^[A-Za-z0-9._:-]{1,128}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHA256 = /^[0-9a-f]{64}$/i;

const ATTACHMENT_KEYS = (
  'id merchant_id file_name file_size mime_type checksum_sha256 storage_key entity_type entity_id ' +
  'branch_id warehouse_id uploaded_by status retention_days expires_at metadata created_at updated_at'
).split(' ');

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function clientFallbackId(): string {
  return `web-${hex(crypto.getRandomValues(new Uint8Array(12)))}`;
}

async function sha256Hex(bytes: ArrayBuffer): Promise<string | null> {
  if (!globalThis.crypto?.subtle) return null;
  return hex(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)));
}

function correlationOf(body: unknown, response: Response, fallback: string): string {
  const meta = isRecord(body) && isRecord(body.meta) ? body.meta : null;
  if (typeof meta?.correlation_id === 'string' && SAFE_ID.test(meta.correlation_id)) {
    return meta.correlation_id;
  }
  const fromHeader = response.headers.get('x-correlation-id');
  return fromHeader && SAFE_ID.test(fromHeader) ? fromHeader : fallback;
}

/** Strips path prefixes, traversal, control characters, and OS-forbidden filename characters. */
export function sanitizeDownloadFileName(raw: string): string {
  if (!raw || typeof raw !== 'string') return 'attachment';
  const base = raw
    .replace(/^.*[\\/]/, '')
    .replace(/\s+/g, ' ')
    .replace(/[<>:"/\\|?*\u0000-\u001f\u007f]/g, '_')
    .replace(/[\p{Cc}\p{Cf}]/gu, '_')
    .trim()
    .replace(/^\.+/, '')
    .replace(/[. ]+$/, '')
    .slice(0, 255)
    .trim();
  if (!base || base === '.' || base === '..') return 'attachment';
  return base;
}

/** Parses RFC 6266 / RFC 5987 Content-Disposition and always sanitizes the output filename. */
export function extractDownloadFileName(
  contentDisposition: string | null,
  fallbackName: string
): string {
  if (contentDisposition) {
    const extMatch = /filename\*\s*=\s*(?:UTF-8|utf-8)''([^;\s]+)/i.exec(contentDisposition);
    if (extMatch?.[1]) {
      try {
        return sanitizeDownloadFileName(decodeURIComponent(extMatch[1]));
      } catch {
        // Fall through to quoted/plain filename if percent-encoding is invalid.
      }
    }
    const quotedMatch = /filename\s*=\s*"([^"]+)"/i.exec(contentDisposition);
    if (quotedMatch?.[1]) {
      return sanitizeDownloadFileName(quotedMatch[1]);
    }
    const plainMatch = /filename\s*=\s*([^;\s]+)/i.exec(contentDisposition);
    if (plainMatch?.[1]) {
      return sanitizeDownloadFileName(plainMatch[1]);
    }
  }
  return sanitizeDownloadFileName(fallbackName);
}

/** Builds the documented A3 GET /api/v1/attachments query with explicit RETURN scope. */
export function buildAttachmentListUrl(params: {
  entityId?: string;
  page: number;
  pageSize: number;
}): string {
  const url = new URL(`${API_BASE}/api/v1/attachments`);
  url.searchParams.set('entity_type', 'RETURN');
  const trimmedEntityId = params.entityId?.trim();
  if (trimmedEntityId) {
    url.searchParams.set('entity_id', trimmedEntityId);
  }
  url.searchParams.set('page', String(params.page));
  url.searchParams.set('page_size', String(params.pageSize));
  return url.toString();
}

function parseAttachmentItem(raw: unknown, scope?: ScopedEvidence): ReturnEvidenceItem | null {
  if (!hasExactly(raw, ATTACHMENT_KEYS)) return null;
  const checksum = raw.checksum_sha256;
  const valid =
    typeof raw.id === 'string' &&
    UUID.test(raw.id) &&
    typeof raw.merchant_id === 'string' &&
    typeof raw.file_name === 'string' &&
    raw.file_name.trim().length > 0 &&
    Number.isSafeInteger(raw.file_size) &&
    (raw.file_size as number) > 0 &&
    typeof raw.mime_type === 'string' &&
    raw.mime_type.trim().length > 0 &&
    typeof checksum === 'string' &&
    SHA256.test(checksum) &&
    typeof raw.storage_key === 'string' &&
    (scope
      ? raw.entity_type === scope.type &&
        raw.entity_id === scope.id &&
        raw.merchant_id === scope.merchantId
      : raw.entity_type === 'RETURN') &&
    isNullableString(raw.entity_id) &&
    isNullableString(raw.branch_id) &&
    isNullableString(raw.warehouse_id) &&
    typeof raw.uploaded_by === 'string' &&
    raw.status === 'ACTIVE' &&
    (raw.retention_days === null ||
      (Number.isSafeInteger(raw.retention_days) && (raw.retention_days as number) > 0)) &&
    (raw.expires_at === null || isIso(raw.expires_at)) &&
    (raw.metadata === null || isRecord(raw.metadata)) &&
    isIso(raw.created_at) &&
    isIso(raw.updated_at);
  if (!valid) return null;

  const meta = isRecord(raw.metadata) ? raw.metadata : null;
  const scanStatus = typeof meta?.scan_status === 'string' ? meta.scan_status : null;
  return {
    id: raw.id as string,
    fileName: raw.file_name as string,
    fileSize: raw.file_size as number,
    mimeType: raw.mime_type as string,
    checksum: checksum.toLowerCase(),
    entityId: raw.entity_id as string | null,
    retentionDays: raw.retention_days as number | null,
    expiresAt: raw.expires_at as string | null,
    createdAt: raw.created_at as string,
    updatedAt: raw.updated_at as string,
    scanStatus,
    clearance:
      !scope && scanStatus === 'QUARANTINED'
        ? 'quarantined'
        : scanStatus !== null && READABLE_SCANS.has(scanStatus)
          ? 'cleared'
          : 'uncleared',
  };
}

function classifyFailure(status: number, body: unknown, correlationId: string): EvidenceReadError {
  const error = isRecord(body) && isRecord(body.error) ? body.error : null;
  const code = typeof error?.code === 'string' ? error.code : null;
  if (status === 401) return new EvidenceReadError('unauthenticated', correlationId);
  if (status === 403) {
    return new EvidenceReadError(
      code === 'SCOPE_FORBIDDEN' ? 'scope_forbidden' : 'forbidden',
      correlationId
    );
  }
  if (status === 404) return new EvidenceReadError('not_found', correlationId);
  if (status === 400) return new EvidenceReadError('rejected', correlationId);
  if (status === 409) {
    return new EvidenceReadError(
      code === 'ATTACHMENT_NOT_CLEARED' ? 'not_cleared' : 'unavailable',
      correlationId
    );
  }
  if (status === 500 && code === 'ATTACHMENT_INTEGRITY_FAILED') {
    return new EvidenceReadError('integrity_failed', correlationId);
  }
  if (status === 503 && code === 'STORAGE_UNAVAILABLE') {
    return new EvidenceReadError('storage_unavailable', correlationId);
  }
  return new EvidenceReadError('unavailable', correlationId);
}

/** GET /api/v1/attachments with explicit RETURN entity_type, optional entity_id, and pagination. */
export async function listReturnEvidence(
  token: string,
  params: { entityId?: string; page: number; pageSize: number },
  signal: AbortSignal
): Promise<ReturnEvidenceListPage> {
  return listEvidence(buildAttachmentListUrl(params), token, params, signal);
}

export async function listClaimAttachments(
  owner: { token: string; merchantId: string },
  id: string,
  params: { page: number; pageSize: number },
  signal: AbortSignal
): Promise<ReturnEvidenceListPage> {
  if (!UUID.test(id)) throw new EvidenceReadError('rejected', clientFallbackId());
  const claim: ScopedEvidence = {
    type: 'CLAIM',
    id: id.toLowerCase(),
    merchantId: owner.merchantId,
  };
  const url = new URL(`${API_BASE}/api/v1/claims/${claim.id}/attachments`);
  url.searchParams.set('page', String(params.page));
  url.searchParams.set('page_size', String(params.pageSize));
  return listEvidence(url.toString(), owner.token, params, signal, claim);
}

const scopedAttachmentResource = { STATEMENT: 'carrier-statements', DISCREPANCY: 'findings' };
const scopedAttachmentPath = (type: BrowsableEvidenceType, id: string) =>
  `/api/v1/${scopedAttachmentResource[type]}/${id.toLowerCase()}/attachments`;

export async function listStatementEvidence(
  owner: { token: string; merchantId: string },
  id: string,
  params: { page: number; pageSize: number },
  signal: AbortSignal
): Promise<ReturnEvidenceListPage> {
  return listScopedEvidence(owner, 'STATEMENT', id, params, signal);
}

export async function listScopedEvidence(
  owner: { token: string; merchantId: string },
  type: BrowsableEvidenceType,
  id: string,
  params: { page: number; pageSize: number },
  signal: AbortSignal
): Promise<ReturnEvidenceListPage> {
  if (!UUID.test(id)) throw new EvidenceReadError('rejected', clientFallbackId());
  const url = new URL(`${API_BASE}${scopedAttachmentPath(type, id)}`);
  url.searchParams.set('page', String(params.page));
  url.searchParams.set('page_size', String(params.pageSize));
  return listEvidence(url.toString(), owner.token, params, signal, {
    type,
    id: id.toLowerCase(),
    merchantId: owner.merchantId,
  });
}

async function listEvidence(
  url: string,
  token: string,
  params: { page: number; pageSize: number },
  signal: AbortSignal,
  scope?: ScopedEvidence
): Promise<ReturnEvidenceListPage> {
  const fallback = clientFallbackId();
  let response: Response;
  try {
    response = await fetch(url, {
      method: 'GET',
      cache: 'no-store',
      signal,
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch (error) {
    if (signal.aborted) throw error;
    throw new EvidenceReadError('unavailable', fallback);
  }
  const body: unknown = await response.json().catch(() => null);
  if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
  const correlationId = correlationOf(body, response, fallback);
  if (response.status !== 200) {
    if (response.ok) throw new EvidenceReadError('unavailable', correlationId);
    throw classifyFailure(response.status, body, correlationId);
  }
  if (!hasExactly(body, ['success', 'data', 'meta']) || body.success !== true) {
    throw new EvidenceReadError('unavailable', correlationId);
  }
  const { data, meta } = body;
  if (
    !Array.isArray(data) ||
    !hasExactly(meta, ['correlation_id', 'total', 'page', 'page_size']) ||
    typeof meta.correlation_id !== 'string' ||
    !SAFE_ID.test(meta.correlation_id) ||
    !Number.isSafeInteger(meta.total) ||
    (meta.total as number) < 0 ||
    meta.page !== params.page ||
    meta.page_size !== params.pageSize
  ) {
    throw new EvidenceReadError('unavailable', correlationId);
  }
  const items: ReturnEvidenceItem[] = [];
  for (const rawItem of data) {
    const parsed = parseAttachmentItem(rawItem, scope);
    if (!parsed) throw new EvidenceReadError('unavailable', meta.correlation_id);
    items.push(parsed);
  }
  return {
    items,
    total: meta.total as number,
    page: meta.page as number,
    pageSize: meta.page_size as number,
    correlationId: meta.correlation_id,
  };
}

/** GET /api/v1/attachments/{id} metadata read with strict schema and ID binding. */
export async function getReturnEvidenceMetadata(
  token: string,
  id: string,
  signal: AbortSignal
): Promise<ReturnEvidenceDetail> {
  return requestReturnMetadata(token, id, signal);
}

export async function quarantineReturnEvidence(
  token: string,
  id: string,
  entityId: string | null,
  signal: AbortSignal
) {
  const confirmation: operations['quarantineReturnAttachment']['requestBody']['content']['application/json'] =
    { confirm: true };
  const result = await requestReturnMetadata(token, id, signal, confirmation);
  if (!entityId || result.item.entityId !== entityId || result.item.clearance !== 'quarantined') {
    throw new EvidenceReadError('unavailable', result.correlationId);
  }
  return result;
}

async function requestReturnMetadata(
  token: string,
  id: string,
  signal: AbortSignal,
  confirmation?: { confirm: true }
): Promise<ReturnEvidenceDetail> {
  const fallback = clientFallbackId();
  if (!UUID.test(id)) throw new EvidenceReadError('rejected', fallback);
  let response: Response;
  try {
    const path = `${API_BASE}/api/v1/attachments/${encodeURIComponent(id)}`;
    response = await fetch(confirmation ? path + '/quarantine' : path, {
      method: confirmation ? 'POST' : 'GET',
      body: confirmation && JSON.stringify(confirmation),
      cache: 'no-store',
      signal,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(confirmation && { 'Content-Type': 'application/json' }),
      },
    });
  } catch (error) {
    if (signal.aborted) throw error;
    throw new EvidenceReadError('unavailable', fallback);
  }
  const body: unknown = await response.json().catch(() => null);
  if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
  const correlationId = correlationOf(body, response, fallback);
  if (response.status !== 200) {
    if (response.ok) throw new EvidenceReadError('unavailable', correlationId);
    if (confirmation && (response.status === 409 || response.status === 413)) {
      throw new EvidenceReadError('rejected', correlationId);
    }
    throw classifyFailure(response.status, body, correlationId);
  }
  if (!hasExactly(body, ['success', 'data', 'meta']) || body.success !== true) {
    throw new EvidenceReadError('unavailable', correlationId);
  }
  const { data, meta } = body;
  if (
    !hasExactly(meta, ['correlation_id']) ||
    typeof meta.correlation_id !== 'string' ||
    !SAFE_ID.test(meta.correlation_id)
  ) {
    throw new EvidenceReadError('unavailable', correlationId);
  }
  const item = parseAttachmentItem(data);
  if (!item || item.id.toLowerCase() !== id.toLowerCase()) {
    throw new EvidenceReadError('unavailable', meta.correlation_id);
  }
  return { item, correlationId: meta.correlation_id };
}

/**
 * GET /api/v1/attachments/{id}/download authenticated binary download.
 * Never exposes public/raw storage URLs, rejects HTTP 200 JSON error bodies, verifies SHA-256
 * integrity when Web Crypto is available, and sanitizes the Content-Disposition filename.
 */
export async function downloadReturnEvidence(
  token: string,
  item: ReturnEvidenceItem,
  signal: AbortSignal
): Promise<ReturnEvidenceDownload> {
  return downloadEvidence('/api/v1/attachments', token, item, signal);
}

export async function downloadClaimAttachment(
  token: string,
  claimId: string,
  item: ReturnEvidenceItem,
  signal: AbortSignal
): Promise<ReturnEvidenceDownload> {
  if (!UUID.test(claimId) || item.entityId !== claimId.toLowerCase()) {
    throw new EvidenceReadError('rejected', clientFallbackId());
  }
  return downloadEvidence(
    `/api/v1/claims/${claimId.toLowerCase()}/attachments`,
    token,
    item,
    signal,
    true
  );
}

export async function downloadStatementEvidence(
  token: string,
  statementId: string,
  item: ReturnEvidenceItem,
  signal: AbortSignal
): Promise<ReturnEvidenceDownload> {
  return downloadScopedEvidence(token, 'STATEMENT', statementId, item, signal);
}

export async function downloadScopedEvidence(
  token: string,
  type: BrowsableEvidenceType,
  id: string,
  item: ReturnEvidenceItem,
  signal: AbortSignal
): Promise<ReturnEvidenceDownload> {
  if (!UUID.test(id) || item.entityId !== id.toLowerCase()) {
    throw new EvidenceReadError('rejected', clientFallbackId());
  }
  return downloadEvidence(scopedAttachmentPath(type, id), token, item, signal, true);
}

async function downloadEvidence(
  path: string,
  token: string,
  item: ReturnEvidenceItem,
  signal: AbortSignal,
  verifyContentType = false
): Promise<ReturnEvidenceDownload> {
  const fallback = clientFallbackId();
  if (!UUID.test(item.id)) throw new EvidenceReadError('rejected', fallback);
  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}/${encodeURIComponent(item.id)}/download`, {
      method: 'GET',
      cache: 'no-store',
      signal,
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch (error) {
    if (signal.aborted) throw error;
    throw new EvidenceReadError('unavailable', fallback);
  }

  if (response.status !== 200) {
    const body: unknown = await response.json().catch(() => null);
    if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
    const correlationId = correlationOf(body, response, fallback);
    if (response.ok) throw new EvidenceReadError('unavailable', correlationId);
    throw classifyFailure(response.status, body, correlationId);
  }

  const contentType = (response.headers.get('content-type') || '')
    .split(';')[0]
    .trim()
    .toLowerCase();

  if (contentType === 'application/json' || contentType.endsWith('+json')) {
    const body: unknown = await response.json().catch(() => null);
    if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
    const correlationId = correlationOf(body, response, fallback);
    throw new EvidenceReadError('unexpected_json', correlationId);
  }

  const headerCorrelation = correlationOf(null, response, fallback);
  if (
    !ALLOWED_BINARY_MIMES.has(contentType) ||
    (verifyContentType && contentType !== item.mimeType)
  ) {
    throw new EvidenceReadError('unavailable', headerCorrelation);
  }

  const headerSha = response.headers.get('x-checksum-sha256');
  if (headerSha !== null && headerSha.trim().toLowerCase() !== item.checksum.toLowerCase()) {
    throw new EvidenceReadError('integrity_failed', headerCorrelation);
  }

  let bytes: ArrayBuffer;
  try {
    bytes = await response.arrayBuffer();
  } catch (error) {
    if (signal.aborted) throw error;
    throw new EvidenceReadError('unavailable', headerCorrelation);
  }
  if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
  if (bytes.byteLength === 0) {
    throw new EvidenceReadError('integrity_failed', headerCorrelation);
  }

  const computed = await sha256Hex(bytes);
  if (computed !== null && computed !== item.checksum.toLowerCase()) {
    throw new EvidenceReadError('integrity_failed', headerCorrelation);
  }

  const fileName = extractDownloadFileName(
    response.headers.get('content-disposition'),
    item.fileName
  );
  return {
    blob: new Blob([bytes], { type: contentType }),
    fileName,
    mimeType: contentType,
    size: bytes.byteLength,
    correlationId: headerCorrelation,
  };
}

/** Saves a verified Blob via a temporary object URL and returns an idempotent revoke function. */
export function saveEvidenceBlob(blob: Blob, fileName: string): () => void {
  const safeName = sanitizeDownloadFileName(fileName);
  const url = URL.createObjectURL(blob);
  let revoked = false;
  const revoke = () => {
    if (revoked) return;
    revoked = true;
    URL.revokeObjectURL(url);
  };
  const link = document.createElement('a');
  link.href = url;
  link.download = safeName;
  link.rel = 'noopener noreferrer';
  try {
    document.body.appendChild(link);
    link.click();
  } finally {
    link.remove();
  }
  const timer = setTimeout(revoke, 0);
  return () => {
    clearTimeout(timer);
    revoke();
  };
}
