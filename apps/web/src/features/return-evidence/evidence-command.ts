import type { components } from '@shipde/contracts';

/** Client-side limit; the API default MAX_ATTACHMENT_SIZE_BYTES. The API stays authoritative. */
export const MAX_EVIDENCE_BYTES = 10 * 1024 * 1024;
export const MAX_RETURN_REF_CODE_POINTS = 255;

type EvidenceImageMimeType = Extract<
  components['schemas']['UploadAttachmentRequest']['mime_type'],
  `image/${string}`
>;

const RETURN_PDF_MIME = 'application/pdf';
export type EvidenceMimeType =
  | EvidenceImageMimeType
  | Extract<components['schemas']['UploadAttachmentRequest']['mime_type'], typeof RETURN_PDF_MIME>;

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;
const WEBP_FIRST_CHUNKS = new Set(['VP8 ', 'VP8L', 'VP8X']);

interface EvidenceFormat {
  readonly extensions: readonly string[];
  readonly matchesBytes: (bytes: Uint8Array) => boolean;
}

function hasPngSignature(bytes: Uint8Array): boolean {
  return (
    bytes.length >= PNG_SIGNATURE.length &&
    PNG_SIGNATURE.every((value, index) => bytes[index] === value)
  );
}

function hasJpegSignature(bytes: Uint8Array): boolean {
  return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
}

function asciiAt(bytes: Uint8Array, start: number, end: number): string {
  let out = '';
  for (let i = start; i < end; i += 1) {
    out += String.fromCharCode(bytes[i]);
  }
  return out;
}

function hasWebpSignature(bytes: Uint8Array): boolean {
  if (bytes.length < 20) return false;
  if (asciiAt(bytes, 0, 4) !== 'RIFF' || asciiAt(bytes, 8, 12) !== 'WEBP') return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(4, true) !== bytes.length - 8) return false;
  return WEBP_FIRST_CHUNKS.has(asciiAt(bytes, 12, 16));
}

const EVIDENCE_FORMATS: Readonly<Record<EvidenceImageMimeType, EvidenceFormat>> = {
  'image/png': { extensions: ['.png'], matchesBytes: hasPngSignature },
  'image/jpeg': { extensions: ['.jpg', '.jpeg'], matchesBytes: hasJpegSignature },
  'image/webp': { extensions: ['.webp'], matchesBytes: hasWebpSignature },
};

export const EVIDENCE_MIME_TYPES = Object.keys(
  EVIDENCE_FORMATS
) as readonly EvidenceImageMimeType[];

export const EVIDENCE_FILE_ACCEPT = EVIDENCE_MIME_TYPES.flatMap((mime) => [
  mime,
  ...EVIDENCE_FORMATS[mime].extensions,
]).join(',');

export const RETURN_EVIDENCE_FILE_ACCEPT = `${EVIDENCE_FILE_ACCEPT},${RETURN_PDF_MIME},.pdf`;

export type ReturnRefProblem = 'ref_empty' | 'ref_invalid';

export type EvidenceProblem =
  | ReturnRefProblem
  | 'file_missing'
  | 'not_png'
  | 'file_empty'
  | 'too_large';

export const STATEMENT_XLSX_MIME =
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
export const STATEMENT_EVIDENCE_FILE_ACCEPT = `${EVIDENCE_FILE_ACCEPT},text/csv,.csv,${STATEMENT_XLSX_MIME},.xlsx`;
export type AttachmentEvidenceMimeType = EvidenceMimeType | 'text/csv' | typeof STATEMENT_XLSX_MIME;

export type EvidenceUploadProblem = Exclude<EvidenceProblem, 'not_png'> | 'unsupported_format';

/**
 * One upload request, fixed when the user submits. A retry after a lost answer sends exactly
 * this body with this Idempotency-Key, so the API replays the first attachment (BR-IDEM-02)
 * instead of storing the photo twice.
 */
export interface EvidenceCommand {
  readonly entityType: 'RETURN' | 'CLAIM' | 'STATEMENT' | 'DISCREPANCY';
  readonly returnRef: string;
  readonly fileName: string;
  readonly mimeType: AttachmentEvidenceMimeType;
  readonly size: number;
  /** Lowercase SHA-256 hex, or null where the browser has no Web Crypto (non-HTTPS origin). */
  readonly checksum: string | null;
  readonly body: string;
  readonly idempotencyKey: string;
  /** Shown as the lookup code when the API never answered with its own correlation id. */
  readonly requestId: string;
}

/** Tracking code or return id as the API matches it: trimmed, 1–255 code points, printable. */
export function returnRefProblem(raw: string): ReturnRefProblem | null {
  const ref = raw.trim();
  if (!ref) return 'ref_empty';
  if (Array.from(ref).length > MAX_RETURN_REF_CODE_POINTS) return 'ref_invalid';
  if (/[\u0000-\u001f\u007f]/.test(ref)) return 'ref_invalid';
  return null;
}

/** Case-insensitive extension lookup matching the API's PNG/JPEG/WebP format table. */
export function mimeTypeForFileName(
  fileName: string,
  includeReturnPdf = false
): EvidenceMimeType | null {
  const base = fileName
    .replace(/^.*[\\/]/, '')
    .trim()
    .toLowerCase();
  const dot = base.lastIndexOf('.');
  if (dot === -1) return null;
  const extension = base.slice(dot);
  if (includeReturnPdf && extension === '.pdf') return RETURN_PDF_MIME;
  for (const mime of EVIDENCE_MIME_TYPES) {
    if (EVIDENCE_FORMATS[mime].extensions.includes(extension)) return mime;
  }
  return null;
}

/** Detects the canonical evidence MIME type from the actual file header/container bytes. */
export function detectEvidenceMimeFromBytes(bytes: Uint8Array): EvidenceImageMimeType | null {
  for (const mime of EVIDENCE_MIME_TYPES) {
    if (EVIDENCE_FORMATS[mime].matchesBytes(bytes)) return mime;
  }
  return null;
}

/** Returns the canonical MIME only when filename extension and content signature agree. */
export function detectEvidenceMime(
  fileName: string,
  bytes: Uint8Array,
  includeReturnPdf = false
): EvidenceMimeType | null {
  const byExtension = mimeTypeForFileName(fileName, includeReturnPdf);
  if (!byExtension) return null;
  if (byExtension === RETURN_PDF_MIME) {
    // The server inspects the full document. The chooser only checks the declared format.
    return /^%PDF-(?:1\.[0-7]|2\.0)[\r\n]/.test(asciiAt(bytes, 0, Math.min(bytes.length, 10)))
      ? RETURN_PDF_MIME
      : null;
  }
  return detectEvidenceMimeFromBytes(bytes) === byExtension ? byExtension : null;
}

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** `randomUUID` only exists on HTTPS and localhost; `getRandomValues` works on every origin. */
const randomHex = () => hex(crypto.getRandomValues(new Uint8Array(16)));

function base64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

async function sha256(bytes: Uint8Array<ArrayBuffer>): Promise<string | null> {
  if (!globalThis.crypto?.subtle) return null;
  return hex(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)));
}

export type CommandResult = { command: EvidenceCommand } | { problem: EvidenceUploadProblem };

/** The server remains authoritative for CSV syntax, shape and limits. */
function statementCsvMime(bytes: Uint8Array): 'text/csv' | null {
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return text.trim() && !text.includes(String.fromCharCode(0)) ? 'text/csv' : null;
  } catch {
    return null;
  }
}

/** Check the ZIP header locally. The API validates the workbook and all of its parts. */
function statementXlsxMime(bytes: Uint8Array): typeof STATEMENT_XLSX_MIME | null {
  const zipHeader = [0x50, 0x4b, 0x03, 0x04];
  return zipHeader.every((byte, index) => bytes[index] === byte) ? STATEMENT_XLSX_MIME : null;
}

/** Reads the file once and freezes the exact request; the file may change on disk afterwards. */
export async function createEvidenceCommand(
  rawRef: string,
  file: File | null,
  entityType: EvidenceCommand['entityType'] = 'RETURN'
): Promise<CommandResult> {
  const refProblem = returnRefProblem(rawRef);
  if (refProblem) return { problem: refProblem };
  if (!file) return { problem: 'file_missing' };
  const includeReturnPdf = entityType === 'RETURN';
  const statementName = entityType === 'STATEMENT' ? file.name.trim().toLowerCase() : '';
  const tableMime = statementName.endsWith('.csv')
    ? statementCsvMime
    : statementName.endsWith('.xlsx')
      ? statementXlsxMime
      : null;
  if (!tableMime && !mimeTypeForFileName(file.name, includeReturnPdf)) {
    return { problem: 'unsupported_format' };
  }
  if (file.size === 0) return { problem: 'file_empty' };
  if (file.size > MAX_EVIDENCE_BYTES) return { problem: 'too_large' };
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes.length === 0) return { problem: 'file_empty' };
  if (bytes.length > MAX_EVIDENCE_BYTES) return { problem: 'too_large' };
  const mimeType = tableMime
    ? tableMime(bytes)
    : detectEvidenceMime(file.name, bytes, includeReturnPdf);
  if (!mimeType) return { problem: 'unsupported_format' };
  const returnRef = entityType === 'RETURN' ? rawRef.trim() : rawRef.trim().toLowerCase();
  const checksum = await sha256(bytes);
  const body = JSON.stringify({
    file_name: file.name,
    mime_type: mimeType,
    content_base64: base64(bytes),
    ...(checksum ? { checksum_sha256: checksum } : {}),
    entity_type: entityType,
    entity_id: returnRef,
  });
  return {
    command: Object.freeze({
      entityType,
      returnRef,
      fileName: file.name,
      mimeType,
      size: bytes.length,
      checksum,
      body,
      idempotencyKey: randomHex(),
      requestId: `web-${randomHex()}`,
    }),
  };
}
