import { sessionFetch as fetch } from '@/lib/session-transport';
import {
  resolveRolePermissions,
  type RoleConfiguration,
  type ShellProfile,
} from '@/components/shell/navigation';
import type { AttachmentEvidenceMimeType, EvidenceCommand } from './evidence-command';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

/** The API accepts return evidence from either capability (return-scope.ts). */
export const UPLOAD_PERMISSIONS = ['shipment:receive_return', 'iam:shop_config'] as const;

/**
 * 400 `rejected` and 409 `conflict` stored nothing. `failed` is a 5xx replay of a key whose upload
 * failed for good: nothing stored, start again. `unavailable` has no usable answer, so the photo
 * may or may not have been stored.
 */
export type EvidenceFailure =
  | 'unauthenticated'
  | 'forbidden'
  | 'rejected'
  | 'conflict'
  | 'failed'
  | 'unavailable';

export const REJECT_CODES = [
  'EMPTY_FILE',
  'FILE_TOO_LARGE',
  'INVALID_FILE_TYPE',
  'CHECKSUM_MISMATCH',
] as const;
export type RejectCode = (typeof REJECT_CODES)[number];

/** Carries only a kind, a known code and a lookup code. Server text is never shown. */
export class EvidenceError extends Error {
  constructor(
    readonly kind: EvidenceFailure,
    readonly correlationId: string,
    readonly detail: RejectCode | null = null
  ) {
    super(kind);
    this.name = 'EvidenceError';
  }
}

export interface EvidenceDone {
  attachmentId: string;
  returnRef: string;
  fileName: string;
  mimeType: AttachmentEvidenceMimeType;
  size: number;
  checksum: string;
  expiresAt: string | null;
  correlationId: string;
}

/** Decided from the status alone, before the body is read, so a broken body cannot unlock. */
const KIND_BY_STATUS: Record<number, EvidenceFailure> = {
  400: 'rejected',
  401: 'unauthenticated',
  403: 'forbidden',
  409: 'conflict',
};

type Json = Record<string, unknown>;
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

function correlationOf(body: unknown, response: Response, fallback: string): string {
  const meta = isRecord(body) && isRecord(body.meta) ? body.meta : null;
  if (typeof meta?.correlation_id === 'string' && SAFE_ID.test(meta.correlation_id)) {
    return meta.correlation_id;
  }
  const fromHeader = response.headers.get('x-correlation-id');
  return fromHeader && SAFE_ID.test(fromHeader) ? fromHeader : fallback;
}

const ATTACHMENT_KEYS = (
  'id merchant_id file_name file_size mime_type checksum_sha256 storage_key entity_type entity_id ' +
  'branch_id warehouse_id uploaded_by status retention_days expires_at metadata created_at updated_at'
).split(' ');

/** AttachmentSingleResponse, checked strictly and bound to the command that was sent. */
function parseAttachment(
  body: unknown,
  command: EvidenceCommand,
  expectedMerchantId?: string
): EvidenceDone | null {
  if (!hasExactly(body, ['success', 'data', 'meta']) || body.success !== true) return null;
  const { data, meta } = body;
  if (!hasExactly(meta, ['correlation_id']) || typeof meta.correlation_id !== 'string') return null;
  if (!SAFE_ID.test(meta.correlation_id) || !hasExactly(data, ATTACHMENT_KEYS)) return null;
  const checksum = data.checksum_sha256;
  const valid =
    typeof data.id === 'string' &&
    UUID.test(data.id) &&
    typeof data.merchant_id === 'string' &&
    (expectedMerchantId === undefined || data.merchant_id === expectedMerchantId) &&
    typeof data.file_name === 'string' &&
    data.file_size === command.size &&
    data.mime_type === command.mimeType &&
    typeof checksum === 'string' &&
    /^[0-9a-f]{64}$/.test(checksum) &&
    (command.checksum === null || checksum === command.checksum) &&
    typeof data.storage_key === 'string' &&
    data.entity_type === command.entityType &&
    data.entity_id === command.returnRef &&
    isNullableString(data.branch_id) &&
    isNullableString(data.warehouse_id) &&
    typeof data.uploaded_by === 'string' &&
    data.status === 'ACTIVE' &&
    (data.retention_days === null ||
      (Number.isSafeInteger(data.retention_days) && (data.retention_days as number) > 0)) &&
    (data.expires_at === null || isIso(data.expires_at)) &&
    (data.metadata === null || isRecord(data.metadata)) &&
    isIso(data.created_at) &&
    isIso(data.updated_at);
  if (!valid) return null;
  return {
    attachmentId: data.id as string,
    returnRef: command.returnRef,
    fileName: command.fileName,
    mimeType: command.mimeType,
    size: command.size,
    checksum,
    expiresAt: data.expires_at as string | null,
    correlationId: meta.correlation_id,
  };
}

function failureOf(status: number, body: unknown, correlationId: string): EvidenceError {
  const error = isRecord(body) && isRecord(body.error) ? body.error : null;
  const code = typeof error?.code === 'string' ? error.code : null;
  const kind = KIND_BY_STATUS[status];
  if (kind === 'rejected') {
    const detail = REJECT_CODES.find((known) => known === code) ?? null;
    return new EvidenceError('rejected', correlationId, detail);
  }
  if (kind) return new EvidenceError(kind, correlationId);
  // The API replays a key whose upload failed with retryable false; resending it cannot succeed.
  const finalKey =
    status >= 500 &&
    error?.retryable === false &&
    (code === 'STORAGE_UNAVAILABLE' || code === 'UPLOAD_FAILED');
  return new EvidenceError(finalKey ? 'failed' : 'unavailable', correlationId);
}

/**
 * POST /api/v1/attachments/upload with the command's fixed body and Idempotency-Key.
 * `onStatus` runs as soon as the status line arrives, before the body is read.
 */
export async function postReturnEvidence(
  token: string,
  command: EvidenceCommand,
  signal: AbortSignal,
  onStatus: (status: number) => void
): Promise<EvidenceDone> {
  return postEvidence(token, command, signal, onStatus);
}

export async function postClaimEvidence(
  owner: { token: string; merchantId: string },
  command: EvidenceCommand,
  signal: AbortSignal
): Promise<EvidenceDone> {
  if (command.entityType !== 'CLAIM' || !UUID.test(command.returnRef) || !owner.merchantId) {
    throw new EvidenceError('rejected', command.requestId);
  }
  return postEvidence(owner.token, command, signal, () => undefined, owner.merchantId);
}

export async function postStatementEvidence(
  owner: { token: string; merchantId: string },
  command: EvidenceCommand,
  signal: AbortSignal
): Promise<EvidenceDone> {
  if (command.entityType !== 'STATEMENT' || !UUID.test(command.returnRef) || !owner.merchantId) {
    throw new EvidenceError('rejected', command.requestId);
  }
  return postEvidence(owner.token, command, signal, () => undefined, owner.merchantId);
}

export async function postDiscrepancyEvidence(
  owner: { token: string; merchantId: string },
  command: EvidenceCommand,
  signal: AbortSignal
): Promise<EvidenceDone> {
  if (command.entityType !== 'DISCREPANCY' || !UUID.test(command.returnRef) || !owner.merchantId) {
    throw new EvidenceError('rejected', command.requestId);
  }
  return postEvidence(owner.token, command, signal, () => undefined, owner.merchantId);
}

async function postEvidence(
  token: string,
  command: EvidenceCommand,
  signal: AbortSignal,
  onStatus: (status: number) => void,
  expectedMerchantId?: string
): Promise<EvidenceDone> {
  let response: Response;
  try {
    response = await fetch(`${API_BASE}/api/v1/attachments/upload`, {
      method: 'POST',
      cache: 'no-store',
      signal,
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': command.idempotencyKey,
      },
      body: command.body,
    });
  } catch (error) {
    if (signal.aborted) throw error;
    throw new EvidenceError('unavailable', command.requestId);
  }
  onStatus(response.status);
  const body: unknown = await response.json().catch(() => null);
  if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
  const correlationId = correlationOf(body, response, command.requestId);
  if (response.status !== 201) {
    if (response.ok) throw new EvidenceError('unavailable', correlationId);
    if (response.status === 404 && expectedMerchantId !== undefined) {
      throw new EvidenceError('rejected', correlationId);
    }
    throw failureOf(response.status, body, correlationId);
  }
  const done = parseAttachment(body, command, expectedMerchantId);
  if (!done) throw new EvidenceError('unavailable', correlationId);
  return done;
}

export type UploadAccess = 'allowed' | 'forbidden' | 'unauthenticated' | 'unavailable';

export type ReturnEvidenceAccess = Exclude<UploadAccess, 'allowed'> | { canQuarantine: boolean };

export async function loadUploadAccess(token: string, signal: AbortSignal): Promise<UploadAccess> {
  const access = await loadReturnEvidenceAccess(token, signal);
  return typeof access === 'string' ? access : 'allowed';
}

/** Permissions resolved the way the app shell does: GET /me and /roles, then the role's codes. */
export async function loadReturnEvidenceAccess(
  token: string,
  signal: AbortSignal
): Promise<ReturnEvidenceAccess> {
  try {
    const options = { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store', signal };
    const [me, roles] = await Promise.all([
      fetch(`${API_BASE}/api/v1/me`, options as RequestInit),
      fetch(`${API_BASE}/api/v1/roles`, options as RequestInit),
    ]);
    if (me.status === 401 || roles.status === 401) return 'unauthenticated';
    if (me.status === 403 || roles.status === 403) return 'forbidden';
    if (me.status !== 200 || roles.status !== 200) return 'unavailable';
    const profile: unknown = (await me.json())?.data;
    const list: unknown = (await roles.json())?.data?.roles;
    if (!isRecord(profile) || typeof profile.role !== 'string' || !Array.isArray(list)) {
      return 'unavailable';
    }
    const wellFormed = list.every(
      (role) =>
        isRecord(role) &&
        Array.isArray(role.permissions) &&
        role.permissions.every((p: unknown) => isRecord(p) && typeof p.code === 'string')
    );
    if (!wellFormed) return 'unavailable';
    const granted = resolveRolePermissions(
      profile as unknown as ShellProfile,
      list as RoleConfiguration[]
    );
    return UPLOAD_PERMISSIONS.some((code) => granted.includes(code))
      ? { canQuarantine: granted.includes('iam:shop_config') }
      : 'forbidden';
  } catch (error) {
    if (signal.aborted) throw error;
    return 'unavailable';
  }
}
