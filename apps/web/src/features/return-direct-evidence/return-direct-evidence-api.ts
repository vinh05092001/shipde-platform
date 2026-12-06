import type { components } from '@shipde/contracts';
import { closed, isObject, isUuid } from '@/features/cod-ledger/cod-ledger-api';

export type CaptureReturnEvidenceRequest = components['schemas']['CaptureReturnEvidenceRequest'];
export type ReturnDirectEvidence = components['schemas']['ReturnDirectEvidence'];

export type ReturnDirectEvidenceApiResult<T> =
  | { ok: true; data: T; correlationId: string | null }
  | { ok: false; kind: 'unauthorized'; correlationId: string | null }
  | { ok: false; kind: 'forbidden'; code: string | null; correlationId: string | null }
  | { ok: false; kind: 'not_found'; correlationId: string | null }
  | {
      ok: false;
      kind: 'validation' | 'conflict' | 'too_large' | 'server' | 'network';
      code: string | null;
      correlationId: string | null;
      retryable: boolean;
    };

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
const SHA256_LOWER_RE = /^[a-f0-9]{64}$/;
const SHA256_HEX_RE = /^[0-9a-fA-F]{64}$/;
const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;

const isUuidString = (v: unknown): v is string => typeof v === 'string' && isUuid(v);
const isPosInt = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 1;
const nonEmpty = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;
const isIsoDateTime = (v: unknown): v is string =>
  typeof v === 'string' && v.length >= 20 && !Number.isNaN(Date.parse(v));

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

export function isPngBytes(bytes: Uint8Array): boolean {
  if (bytes.length < PNG_MAGIC.length) return false;
  for (let i = 0; i < PNG_MAGIC.length; i += 1) {
    if (bytes[i] !== PNG_MAGIC[i]) return false;
  }
  return true;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i] ?? 0);
  }
  return btoa(binary);
}

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

export function sha256PureJsHex(bytes: Uint8Array): string {
  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;
  const w = new Uint32Array(64);

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i += 1) {
      const w15 = w[i - 15] ?? 0;
      const w2 = w[i - 2] ?? 0;
      const s0 = ((w15 >>> 7) | (w15 << 25)) ^ ((w15 >>> 18) | (w15 << 14)) ^ (w15 >>> 3);
      const s1 = ((w2 >>> 17) | (w2 << 15)) ^ ((w2 >>> 19) | (w2 << 13)) ^ (w2 >>> 10);
      w[i] = ((w[i - 16] ?? 0) + s0 + (w[i - 7] ?? 0) + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i += 1) {
      const s1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + s1 + ch + (SHA256_K[i] ?? 0) + (w[i] ?? 0)) >>> 0;
      const s0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (s0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7].map((v) => v.toString(16).padStart(8, '0')).join('');
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  if (
    typeof crypto !== 'undefined' &&
    crypto.subtle &&
    typeof crypto.subtle.digest === 'function'
  ) {
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const digest = await crypto.subtle.digest('SHA-256', copy.buffer);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  return sha256PureJsHex(bytes);
}

export function validateCaptureInput(input: {
  fileName: string;
  mimeType: string;
  contentBase64: string;
  checksumSha256?: string;
}): string | null {
  if (!input.fileName.trim() || hasControlChar(input.fileName)) {
    return 'Tên tệp ảnh bằng chứng không hợp lệ.';
  }
  if (input.fileName.includes('/') || input.fileName.includes('\\')) {
    return 'Tên tệp không được chứa ký tự đường dẫn.';
  }
  if (input.mimeType !== 'image/png') {
    return 'Chụp bằng chứng trực tiếp hiện chỉ chấp nhận tệp PNG gốc (image/png).';
  }
  if (!input.contentBase64.trim()) {
    return 'Chưa có dữ liệu ảnh PNG để gửi lên máy chủ.';
  }
  if (input.checksumSha256 !== undefined && !SHA256_HEX_RE.test(input.checksumSha256)) {
    return 'Mã băm SHA-256 phải gồm đúng 64 ký tự hex (không có khoảng trắng).';
  }
  return null;
}

export function decodeReturnDirectEvidence(raw: unknown): ReturnDirectEvidence {
  if (
    !isObject(raw) ||
    !closed(raw, [
      'id',
      'return_id',
      'attachment_id',
      'waybill',
      'actor_user_id',
      'server_captured_at',
      'checksum_sha256',
      'file_size',
      'mime_type',
    ]) ||
    !isUuidString(raw.id) ||
    !isUuidString(raw.return_id) ||
    !isUuidString(raw.attachment_id) ||
    !nonEmpty(raw.waybill) ||
    !isUuidString(raw.actor_user_id) ||
    !isIsoDateTime(raw.server_captured_at) ||
    typeof raw.checksum_sha256 !== 'string' ||
    !SHA256_LOWER_RE.test(raw.checksum_sha256) ||
    !isPosInt(raw.file_size) ||
    raw.mime_type !== 'image/png'
  ) {
    throw new Error('invalid return direct evidence');
  }
  return {
    id: raw.id,
    return_id: raw.return_id,
    attachment_id: raw.attachment_id,
    waybill: raw.waybill,
    actor_user_id: raw.actor_user_id,
    server_captured_at: raw.server_captured_at,
    checksum_sha256: raw.checksum_sha256,
    file_size: raw.file_size,
    mime_type: 'image/png',
  };
}

async function parseDirectEvidenceResponse<T>(
  response: Response,
  decodeData: (raw: unknown) => T
): Promise<ReturnDirectEvidenceApiResult<T>> {
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    return { ok: false, kind: 'server', code: null, correlationId: null, retryable: true };
  }

  if (response.ok) {
    if (
      !isObject(body) ||
      !closed(body, ['success', 'data', 'meta']) ||
      body.success !== true ||
      !isObject(body.meta) ||
      !closed(body.meta, ['correlation_id']) ||
      typeof body.meta.correlation_id !== 'string'
    ) {
      return { ok: false, kind: 'server', code: null, correlationId: null, retryable: false };
    }
    const cid = body.meta.correlation_id.length > 0 ? body.meta.correlation_id : null;
    try {
      return { ok: true, data: decodeData(body.data), correlationId: cid };
    } catch {
      return { ok: false, kind: 'server', code: null, correlationId: cid, retryable: false };
    }
  }

  const meta = isObject(body) && isObject(body.meta) ? body.meta : null;
  const err = isObject(body) && isObject(body.error) ? body.error : null;
  const correlationId =
    meta && typeof meta.correlation_id === 'string' && meta.correlation_id.length > 0
      ? meta.correlation_id
      : null;
  const code = err && typeof err.code === 'string' ? err.code : null;
  const retryable = Boolean(err && err.retryable === true);

  if (response.status === 401) return { ok: false, kind: 'unauthorized', correlationId };
  if (response.status === 403) return { ok: false, kind: 'forbidden', code, correlationId };
  if (response.status === 404) return { ok: false, kind: 'not_found', correlationId };
  if (response.status === 413) {
    return { ok: false, kind: 'too_large', code, correlationId, retryable: false };
  }
  if (response.status === 409) {
    return { ok: false, kind: 'conflict', code, correlationId, retryable };
  }
  if (response.status === 400) {
    return { ok: false, kind: 'validation', code, correlationId, retryable: false };
  }
  return {
    ok: false,
    kind: 'server',
    code,
    correlationId,
    retryable: response.status >= 500 || retryable,
  };
}

export async function listReturnDirectEvidence(
  token: string,
  returnId: string,
  signal?: AbortSignal
): Promise<ReturnDirectEvidenceApiResult<ReturnDirectEvidence[]>> {
  const url = `${API_BASE}/api/v1/returns/${encodeURIComponent(returnId)}/direct-evidence`;
  try {
    const response = await fetch(url, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}` },
      cache: 'no-store',
      signal,
    });
    return await parseDirectEvidenceResponse(response, (raw) => {
      if (!Array.isArray(raw)) throw new Error('expected evidence array');
      return raw.map(decodeReturnDirectEvidence);
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    return { ok: false, kind: 'network', code: null, correlationId: null, retryable: true };
  }
}

export async function captureReturnDirectEvidence(
  token: string,
  returnId: string,
  input: CaptureReturnEvidenceRequest,
  idempotencyKey?: string,
  signal?: AbortSignal
): Promise<ReturnDirectEvidenceApiResult<ReturnDirectEvidence>> {
  const url = `${API_BASE}/api/v1/returns/${encodeURIComponent(returnId)}/direct-evidence`;
  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  };
  if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;

  try {
    const response = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(input),
      cache: 'no-store',
      signal,
    });
    return await parseDirectEvidenceResponse(response, decodeReturnDirectEvidence);
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    return { ok: false, kind: 'network', code: null, correlationId: null, retryable: true };
  }
}
