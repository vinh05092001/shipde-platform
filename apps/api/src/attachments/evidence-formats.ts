import { hasPngSignature } from './png-content';
import { hasPdfHeader, RETURN_PDF_MIME } from './pdf-content';
import { isStatementCsv } from './statement-csv';
import { hasStatementZipHeader, STATEMENT_XLSX_MIME } from './statement-xlsx';

/** One accepted evidence format: its file name extensions and its content gate (A2a.1–A2a.3). */
interface EvidenceFormat {
  extensions: readonly string[];
  entity?: 'STATEMENT' | 'RETURN';
  extensionRequired?: boolean;
  /** Returns a field error code when the bytes are not this format. */
  check(bytes: Buffer): string | undefined;
}

const signature = (ok: boolean) => (ok ? undefined : 'CORRUPTED_OR_INVALID_CONTENT');

function isJpeg(bytes: Buffer) {
  return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
}

function isWebp(bytes: Buffer) {
  if (bytes.length < 20) return false;
  if (bytes.toString('latin1', 0, 4) !== 'RIFF' || bytes.toString('latin1', 8, 12) !== 'WEBP')
    return false;
  // The RIFF size counts every byte after the size field, so trailing or missing bytes fail.
  if (bytes.readUInt32LE(4) !== bytes.length - 8) return false;
  return ['VP8 ', 'VP8L', 'VP8X'].includes(bytes.toString('latin1', 12, 16));
}

const FORMATS: Readonly<Record<string, EvidenceFormat>> = {
  'image/png': { extensions: ['.png'], check: (b) => signature(hasPngSignature(b)) },
  'image/jpeg': { extensions: ['.jpg', '.jpeg'], check: (b) => signature(isJpeg(b)) },
  'image/webp': { extensions: ['.webp'], check: (b) => signature(isWebp(b)) },
  [RETURN_PDF_MIME]: {
    extensions: ['.pdf'],
    entity: 'RETURN',
    extensionRequired: true,
    check: (bytes) => signature(hasPdfHeader(bytes)),
  },
  'text/csv': {
    extensions: ['.csv'],
    entity: 'STATEMENT',
    extensionRequired: true,
    check: (bytes) => signature(isStatementCsv(bytes)),
  },
  [STATEMENT_XLSX_MIME]: {
    extensions: ['.xlsx'],
    entity: 'STATEMENT',
    extensionRequired: true,
    check: (bytes) => signature(hasStatementZipHeader(bytes)),
  },
};

/** The accepted media types, in the order the API documents them. */
export const EVIDENCE_MIME_TYPES = Object.keys(FORMATS);

/** The canonical (trimmed, lower-case) media type, or undefined when it is not accepted. */
export function evidenceMimeType(raw: string, entity?: string | null): string | undefined {
  const mime = raw.trim().toLowerCase();
  if (!Object.hasOwn(FORMATS, mime)) return undefined;
  const allowedEntity = FORMATS[mime].entity;
  return !allowedEntity || allowedEntity === entity ? mime : undefined;
}

/** True when the name has no extension or one that belongs to the canonical media type. */
export function extensionMatches(mime: string, extension: string): boolean {
  const format = FORMATS[mime];
  return (extension === '' && !format.extensionRequired) || format.extensions.includes(extension);
}

/** Runs the canonical media type's content gate; undefined means the bytes passed. */
export function checkEvidenceContent(mime: string, bytes: Buffer): string | undefined {
  return FORMATS[mime].check(bytes);
}
