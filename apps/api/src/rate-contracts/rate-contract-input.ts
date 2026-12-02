import { createHash } from 'node:crypto';
import { CanonicalApiException } from '../auth/auth.service';
import { sanitizeFileName } from '../attachments/attachments.dto';

export const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const VERSION = /^[\p{L}\p{N}][\p{L}\p{N} ._/-]{0,31}$/u;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
const FIELDS = [
  'carrier_account_id',
  'title',
  'version',
  'effective_from',
  'effective_to',
  'file_name',
  'content_base64',
  'checksum_sha256',
];

// Field names only: submitted values and file bytes never enter an error (D7).
export function invalid(field: string | string[], code = 'INVALID_VALUE'): never {
  const fields = [field]
    .flat()
    .map((name) => ({ field: name, code, message: 'Kiểm tra trường này' }));
  throw new CanonicalApiException(
    400,
    'VALIDATION_ERROR',
    'Dữ liệu tài liệu hợp đồng không hợp lệ',
    false,
    undefined,
    fields
  );
}

export function id(value: unknown, field: string): string {
  if (typeof value !== 'string' || !uuid.test(value)) invalid(field);
  return value.toLowerCase();
}

function text(value: unknown, field: string, max: number): string {
  const s = typeof value === 'string' ? value.trim() : '';
  if (!s || s.length > max || /\p{Cc}/u.test(s)) invalid(field);
  return s;
}

function date(value: unknown, field: string): Date {
  const m = typeof value === 'string' ? DATE.exec(value) : null;
  const d = m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])) : null;
  if (!d || d.toISOString().slice(0, 10) !== value) invalid(field);
  return d;
}

/** D4: one PDF per request; MIME is derived from the bytes, never from the client. */
function pdf(b: Record<string, unknown>, maxBytes: number) {
  const raw = typeof b.content_base64 === 'string' ? b.content_base64 : '';
  if (!raw || raw.length % 4 !== 0 || !BASE64.test(raw)) invalid('content_base64');
  const bytes = Buffer.from(raw, 'base64');
  if (bytes.length === 0 || bytes.length > maxBytes) invalid('content_base64', 'FILE_TOO_LARGE');
  if (bytes.subarray(0, 5).toString('latin1') !== '%PDF-') invalid('content_base64', 'NOT_PDF');
  // D5: active PDF content is refused before storage; trusted AV clearance comes later.
  const lower = bytes.toString('latin1').toLowerCase();
  if (['/javascript', '/launch', '/embeddedfile', '/richmedia'].some((p) => lower.includes(p)))
    invalid('content_base64', 'ACTIVE_CONTENT');
  const sha = createHash('sha256').update(bytes).digest('hex');
  const claimed = b.checksum_sha256;
  if (claimed !== undefined && (typeof claimed !== 'string' || claimed.toLowerCase() !== sha))
    invalid('checksum_sha256', 'CHECKSUM_MISMATCH');
  // D7: the fingerprint keeps the raw NFC name, untrimmed, so " a.pdf" and "a.pdf" stay distinct.
  const name = typeof b.file_name === 'string' ? b.file_name.normalize('NFC') : '';
  if (name.length > 255) invalid('file_name');
  return { bytes, sha, name, file_name: sanitizeFileName(text(name, 'file_name', 255)) };
}

export function idempotencyKey(key: unknown): string {
  if (typeof key !== 'string' || key.length < 16 || key.length > 128 || !/^[\x21-\x7e]+$/.test(key))
    invalid('Idempotency-Key', key === undefined ? 'REQUIRED' : 'INVALID_VALUE');
  return key;
}

export function registerInput(body: unknown, maxBytes: number) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) invalid('body');
  const b = body as Record<string, unknown>;
  const unknownFields = Object.keys(b).filter((k) => !FIELDS.includes(k));
  if (unknownFields.length) invalid(unknownFields, 'UNKNOWN_FIELD');
  const from = date(b.effective_from, 'effective_from');
  const to = b.effective_to == null ? null : date(b.effective_to, 'effective_to');
  if (to && to < from) invalid('effective_to', 'BEFORE_EFFECTIVE_FROM');
  const version = text(b.version, 'version', 32);
  if (!VERSION.test(version)) invalid('version');
  const file = pdf(b, maxBytes);
  const intent = {
    carrier_account_id: id(b.carrier_account_id, 'carrier_account_id'),
    title: text(b.title, 'title', 200),
    version,
    effective_from: from,
    effective_to: to,
  };
  // Fixed key order keeps the replay fingerprint independent of JSON property order. The raw
  // (NFC) name is hashed: sanitizing maps distinct names such as giá.pdf and già.pdf together.
  const fingerprint = JSON.stringify([...Object.values(intent), file.name, file.sha]);
  return {
    intent,
    file,
    request_hash: createHash('sha256').update(fingerprint).digest('hex'),
  };
}

function positive(raw: unknown, fallback: number, max: number, field: string) {
  if (raw === undefined) return fallback;
  const n = typeof raw === 'string' && /^[1-9][0-9]{0,5}$/.test(raw) ? Number(raw) : 0;
  if (n < 1 || n > max) invalid(field);
  return n;
}

export function listInput(page: unknown, pageSize: unknown, account: unknown) {
  return {
    page: positive(page, 1, 100000, 'page'),
    page_size: positive(pageSize, 50, 200, 'page_size'),
    carrier_account_id: account === undefined ? undefined : id(account, 'carrier_account_id'),
  };
}

export type RegisterInput = ReturnType<typeof registerInput>;
export type ListInput = ReturnType<typeof listInput>;
