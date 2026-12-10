import { sessionFetch as fetch } from '@/lib/session-transport';
import { storedSessionToken } from '@/features/branch-activity/api';
import { clientRequestId, closed, isObject, isUuid } from '@/features/cod-ledger/cod-ledger-api';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
export const RATE_CONTRACT_DOCUMENTS_PATH = '/api/v1/rate-contract-documents';
export const MAX_PDF_BYTES = 10 * 1024 * 1024;

export interface RateContractDocumentFile {
  file_name: string;
  mime_type: 'application/pdf';
  size_bytes: number;
  checksum_sha256: string;
  scan_status: 'HEURISTIC_PASSED';
}

export interface RateContractDocument {
  id: string;
  carrier_account_id: string;
  title: string;
  version: string;
  effective_from: string;
  effective_to: string | null;
  status: 'DRAFT';
  file: RateContractDocumentFile;
  uploaded_by: string;
  created_at: string;
}

export interface RateContractDocumentInput {
  carrier_account_id: string;
  title: string;
  version: string;
  effective_from: string;
  effective_to?: string | null;
  file_name: string;
  content_base64: string;
}

export type RateContractFailureKind =
  | 'session'
  | 'stale-session'
  | 'forbidden'
  | 'not-found'
  | 'version-exists'
  | 'idempotency-conflict'
  | 'payload-too-large'
  | 'validation'
  | 'unavailable'
  | 'invalid';

export class RateContractError extends Error {
  readonly kind: RateContractFailureKind;
  readonly correlationId: string | null;

  constructor(kind: RateContractFailureKind, correlationId: string | null) {
    super(rateContractErrorMessage(kind));
    this.name = 'RateContractError';
    this.kind = kind;
    this.correlationId = correlationId;
  }
}

export function rateContractErrorMessage(kind: RateContractFailureKind): string {
  switch (kind) {
    case 'session':
    case 'stale-session':
      return 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.';
    case 'forbidden':
      return 'Bạn không có quyền xem hoặc đăng ký hợp đồng cước vận chuyển.';
    case 'not-found':
      return 'Không tìm thấy tài khoản vận chuyển trong phạm vi được cấp quyền của bạn.';
    case 'version-exists':
      return 'Nhãn phiên bản hợp đồng này đã tồn tại cho tài khoản vận chuyển đã chọn.';
    case 'idempotency-conflict':
      return 'Khóa chống trùng lặp đã được dùng cho một nội dung hợp đồng khác.';
    case 'payload-too-large':
      return 'Tệp PDF vượt quá dung lượng tối đa cho phép (10 MB).';
    case 'validation':
      return 'Dữ liệu hợp đồng hoặc tệp PDF không hợp lệ (chỉ chấp nhận PDF sạch không chứa nội dung thực thi).';
    case 'unavailable':
      return 'Kho lưu trữ hoặc máy chủ tạm thời bận. Giữ nguyên biểu mẫu và bấm thử lại.';
    case 'invalid':
      return 'Phản hồi tài liệu hợp đồng từ máy chủ không đúng định dạng.';
  }
}

const DATE_RE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const SHA256_RE = /^[0-9a-f]{64}$/i;
const FILE_KEYS = ['file_name', 'mime_type', 'size_bytes', 'checksum_sha256', 'scan_status'];
const DOC_KEYS = [
  'id',
  'carrier_account_id',
  'title',
  'version',
  'effective_from',
  'effective_to',
  'status',
  'file',
  'uploaded_by',
  'created_at',
];

const isNonEmpty = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '';
const isDate = (v: unknown): v is string => typeof v === 'string' && DATE_RE.test(v);

export function hasPdfSignature(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 5 &&
    bytes[0] === 0x25 && // %
    bytes[1] === 0x50 && // P
    bytes[2] === 0x44 && // D
    bytes[3] === 0x46 && // F
    bytes[4] === 0x2d // -
  );
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    for (let j = 0; j < chunk.length; j += 1) {
      binary += String.fromCharCode(chunk[j]);
    }
  }
  return btoa(binary);
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function decodeRateContractDocument(raw: unknown): RateContractDocument | null {
  if (!isObject(raw) || !closed(raw, DOC_KEYS)) return null;
  if (!isUuid(raw.id) || !isUuid(raw.carrier_account_id) || !isUuid(raw.uploaded_by)) return null;
  if (!isNonEmpty(raw.title) || !isNonEmpty(raw.version) || !isNonEmpty(raw.created_at)) {
    return null;
  }
  if (!isDate(raw.effective_from)) return null;
  if (raw.effective_to !== null && !isDate(raw.effective_to)) return null;
  if (raw.status !== 'DRAFT') return null;

  if (!isObject(raw.file) || !closed(raw.file, FILE_KEYS)) return null;
  if (!isNonEmpty(raw.file.file_name)) return null;
  if (raw.file.mime_type !== 'application/pdf') return null;
  if (
    typeof raw.file.size_bytes !== 'number' ||
    !Number.isSafeInteger(raw.file.size_bytes) ||
    raw.file.size_bytes < 1
  ) {
    return null;
  }
  if (typeof raw.file.checksum_sha256 !== 'string' || !SHA256_RE.test(raw.file.checksum_sha256)) {
    return null;
  }
  if (raw.file.scan_status !== 'HEURISTIC_PASSED') return null;

  return {
    id: raw.id as string,
    carrier_account_id: raw.carrier_account_id as string,
    title: raw.title,
    version: raw.version,
    effective_from: raw.effective_from,
    effective_to: raw.effective_to as string | null,
    status: 'DRAFT',
    file: {
      file_name: raw.file.file_name,
      mime_type: 'application/pdf',
      size_bytes: raw.file.size_bytes,
      checksum_sha256: raw.file.checksum_sha256,
      scan_status: 'HEURISTIC_PASSED',
    },
    uploaded_by: raw.uploaded_by as string,
    created_at: raw.created_at,
  };
}

const readCorrelationId = (body: unknown): string | null =>
  isObject(body) && isObject(body.meta) && typeof body.meta.correlation_id === 'string'
    ? body.meta.correlation_id || null
    : null;

const readErrorCode = (body: unknown): string | null =>
  isObject(body) && isObject(body.error) && typeof body.error.code === 'string'
    ? body.error.code
    : null;

async function readJsonSafe(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

export interface ListRateContractsResult {
  items: RateContractDocument[];
  page: number;
  pageSize: number;
  correlationId: string | null;
}

export async function listRateContractDocuments(
  token: string,
  params: { page: number; pageSize: number; carrierAccountId?: string },
  signal: AbortSignal
): Promise<ListRateContractsResult> {
  if (storedSessionToken() !== token) {
    throw new RateContractError('stale-session', null);
  }
  const qs = new URLSearchParams({
    page: String(params.page),
    page_size: String(params.pageSize),
  });
  if (params.carrierAccountId && params.carrierAccountId.trim()) {
    qs.set('carrier_account_id', params.carrierAccountId.trim());
  }
  const reqId = clientRequestId();
  let response: Response;
  try {
    response = await fetch(`${API_BASE}${RATE_CONTRACT_DOCUMENTS_PATH}?${qs.toString()}`, {
      method: 'GET',
      cache: 'no-store',
      signal,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        'X-Correlation-Id': reqId,
      },
    });
  } catch {
    throw new RateContractError('unavailable', reqId);
  }

  const body = await readJsonSafe(response);
  const correlationId =
    readCorrelationId(body) ?? response.headers.get('x-correlation-id') ?? reqId;

  if (response.status === 401) throw new RateContractError('session', correlationId);
  if (response.status === 403) throw new RateContractError('forbidden', correlationId);
  if (response.status === 400) throw new RateContractError('validation', correlationId);
  if (response.status !== 200) throw new RateContractError('unavailable', correlationId);

  if (!isObject(body) || !Array.isArray(body.data) || !isObject(body.meta)) {
    throw new RateContractError('invalid', correlationId);
  }
  const page =
    typeof body.meta.page === 'number' && Number.isSafeInteger(body.meta.page)
      ? body.meta.page
      : null;
  const pageSize =
    typeof body.meta.page_size === 'number' && Number.isSafeInteger(body.meta.page_size)
      ? body.meta.page_size
      : null;
  if (page === null || page < 1 || pageSize === null || pageSize < 1) {
    throw new RateContractError('invalid', correlationId);
  }

  const items: RateContractDocument[] = [];
  for (const raw of body.data) {
    const decoded = decodeRateContractDocument(raw);
    if (!decoded) throw new RateContractError('invalid', correlationId);
    items.push(decoded);
  }

  return { items, page, pageSize, correlationId };
}

export async function registerRateContractDocument(
  token: string,
  input: RateContractDocumentInput,
  idempotencyKey: string,
  signal: AbortSignal
): Promise<{ document: RateContractDocument; replayed: boolean; correlationId: string | null }> {
  if (storedSessionToken() !== token) {
    throw new RateContractError('stale-session', null);
  }
  const reqId = clientRequestId();
  let response: Response;
  try {
    response = await fetch(`${API_BASE}${RATE_CONTRACT_DOCUMENTS_PATH}`, {
      method: 'POST',
      cache: 'no-store',
      signal,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'Idempotency-Key': idempotencyKey,
        'X-Correlation-Id': reqId,
      },
      body: JSON.stringify(input),
    });
  } catch {
    throw new RateContractError('unavailable', reqId);
  }

  const body = await readJsonSafe(response);
  const correlationId =
    readCorrelationId(body) ?? response.headers.get('x-correlation-id') ?? reqId;

  if (response.status === 401) throw new RateContractError('session', correlationId);
  if (response.status === 403) throw new RateContractError('forbidden', correlationId);
  if (response.status === 404) throw new RateContractError('not-found', correlationId);
  if (response.status === 413) throw new RateContractError('payload-too-large', correlationId);
  if (response.status === 409) {
    const code = readErrorCode(body);
    if (code === 'IDEMPOTENCY_CONFLICT') {
      throw new RateContractError('idempotency-conflict', correlationId);
    }
    throw new RateContractError('version-exists', correlationId);
  }
  if (response.status === 400) throw new RateContractError('validation', correlationId);
  if (response.status !== 200 && response.status !== 201) {
    throw new RateContractError('unavailable', correlationId);
  }

  const document = isObject(body) ? decodeRateContractDocument(body.data) : null;
  if (!document) throw new RateContractError('invalid', correlationId);

  return { document, replayed: response.status === 200, correlationId };
}

export interface RateContractDetailResult {
  document: RateContractDocument;
  correlationId: string | null;
}

export async function fetchRateContractDocumentById(
  token: string,
  documentId: string,
  signal: AbortSignal
): Promise<RateContractDetailResult> {
  if (storedSessionToken() !== token) {
    throw new RateContractError('stale-session', null);
  }
  const reqId = clientRequestId();
  let response: Response;
  try {
    response = await fetch(
      `${API_BASE}${RATE_CONTRACT_DOCUMENTS_PATH}/${encodeURIComponent(documentId)}`,
      {
        method: 'GET',
        cache: 'no-store',
        signal,
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/json',
          'X-Correlation-Id': reqId,
        },
      }
    );
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    throw new RateContractError('unavailable', reqId);
  }

  const body = await readJsonSafe(response);
  const correlationId =
    readCorrelationId(body) ?? response.headers.get('x-correlation-id') ?? reqId;

  if (response.status === 401) throw new RateContractError('session', correlationId);
  if (response.status === 403) throw new RateContractError('forbidden', correlationId);
  if (response.status === 404) throw new RateContractError('not-found', correlationId);
  if (response.status === 400) throw new RateContractError('validation', correlationId);
  if (response.status !== 200) throw new RateContractError('unavailable', correlationId);

  const document = isObject(body) ? decodeRateContractDocument(body.data) : null;
  if (!document || document.id.toLowerCase() !== documentId.toLowerCase()) {
    throw new RateContractError('invalid', correlationId);
  }
  return { document, correlationId };
}
