import { sessionFetch as fetch } from '@/lib/session-transport';
import type { RawImport } from '@shipde/contracts';
import { clientRequestId } from '@/features/claim-policies/claim-policies-api';
import { RawImportApiError, failureOf } from './raw-imports-api';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

const hex = (bytes: Uint8Array) =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');

/** Web Crypto SHA-256, or null outside a secure context where `crypto.subtle` does not exist. */
export async function sha256Hex(bytes: ArrayBuffer): Promise<string | null> {
  if (!globalThis.crypto?.subtle) return null;
  return hex(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)));
}

/**
 * Reads the stored bytes of `record` (FEAT-IMP-01 B2, D23) and returns them only when their size
 * and SHA-256 equal the record the list decoded. Every other outcome rejects with a
 * {@link RawImportApiError} whose kind picks fixed text (D24).
 */
export async function downloadRawImport(
  token: string,
  record: RawImport,
  signal?: AbortSignal
): Promise<Blob> {
  let response: Response;
  try {
    response = await fetch(
      `${API_BASE}/api/v1/raw-imports/${encodeURIComponent(record.id)}/content`,
      { cache: 'no-store', signal, headers: { Authorization: `Bearer ${token}` } }
    );
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new RawImportApiError('unavailable', clientRequestId());
  }
  const header = response.headers.get('x-correlation-id');
  if (response.status !== 200) {
    const body: unknown = await response.json().catch(() => null);
    if (response.ok) throw new RawImportApiError('unavailable', header || clientRequestId());
    throw failureOf(response.status, token, body, header);
  }
  let bytes: ArrayBuffer;
  try {
    bytes = await response.arrayBuffer();
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new RawImportApiError('unavailable', header || clientRequestId());
  }
  const id = header || clientRequestId();
  if (bytes.byteLength !== record.size_bytes) throw new RawImportApiError('mismatch', id);
  const digest = await sha256Hex(bytes);
  if (digest === null) throw new RawImportApiError('unverified', id);
  if (digest !== record.sha256) throw new RawImportApiError('mismatch', id);
  return new Blob([bytes], { type: record.content_type });
}

/** Saves `blob` under `fileName` through a temporary object URL, revoked after the click. */
export function saveBlob(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
