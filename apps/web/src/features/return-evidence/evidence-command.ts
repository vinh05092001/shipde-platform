/** Client-side limit; the API default MAX_ATTACHMENT_SIZE_BYTES. The API stays authoritative. */
export const MAX_EVIDENCE_BYTES = 10 * 1024 * 1024;
export const MAX_RETURN_REF_CODE_POINTS = 255;
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

export type EvidenceProblem =
  | 'ref_empty'
  | 'ref_invalid'
  | 'file_missing'
  | 'not_png'
  | 'file_empty'
  | 'too_large';

/**
 * One upload request, fixed when the user submits. A retry after a lost answer sends exactly
 * this body with this Idempotency-Key, so the API replays the first attachment (BR-IDEM-02)
 * instead of storing the photo twice.
 */
export interface EvidenceCommand {
  readonly returnRef: string;
  readonly fileName: string;
  readonly size: number;
  /** Lowercase SHA-256 hex, or null where the browser has no Web Crypto (non-HTTPS origin). */
  readonly checksum: string | null;
  readonly body: string;
  readonly idempotencyKey: string;
  /** Shown as the lookup code when the API never answered with its own correlation id. */
  readonly requestId: string;
}

/** Tracking code or return id as the API matches it: trimmed, 1–255 code points, printable. */
export function returnRefProblem(raw: string): EvidenceProblem | null {
  const ref = raw.trim();
  if (!ref) return 'ref_empty';
  if (Array.from(ref).length > MAX_RETURN_REF_CODE_POINTS) return 'ref_invalid';
  if (/[\u0000-\u001f\u007f]/.test(ref)) return 'ref_invalid';
  return null;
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

export type CommandResult = { command: EvidenceCommand } | { problem: EvidenceProblem };

/** Reads the file once and freezes the exact request; the file may change on disk afterwards. */
export async function createEvidenceCommand(
  rawRef: string,
  file: File | null
): Promise<CommandResult> {
  const refProblem = returnRefProblem(rawRef);
  if (refProblem) return { problem: refProblem };
  if (!file) return { problem: 'file_missing' };
  if (!/\.png$/i.test(file.name)) return { problem: 'not_png' };
  if (file.size === 0) return { problem: 'file_empty' };
  if (file.size > MAX_EVIDENCE_BYTES) return { problem: 'too_large' };
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (!PNG_SIGNATURE.every((value, index) => bytes[index] === value)) return { problem: 'not_png' };
  const returnRef = rawRef.trim();
  const checksum = await sha256(bytes);
  const body = JSON.stringify({
    file_name: file.name,
    mime_type: 'image/png',
    content_base64: base64(bytes),
    ...(checksum ? { checksum_sha256: checksum } : {}),
    entity_type: 'RETURN',
    entity_id: returnRef,
  });
  return {
    command: Object.freeze({
      returnRef,
      fileName: file.name,
      size: bytes.length,
      checksum,
      body,
      idempotencyKey: randomHex(),
      requestId: `web-${randomHex()}`,
    }),
  };
}
