import { sessionFetch as fetch } from '@/lib/session-transport';
import type { CreateExportJobRequest, ExportJobItem, ExportResource } from '@shipde/contracts';
import {
  resolveRolePermissions,
  type RoleConfiguration,
  type ShellProfile,
} from '@/components/shell/navigation';
import { capabilityOffOf, type CapabilityOff } from '@/features/shop-entitlements/capability-off';
import { decodeExportHistory, type ExportHistoryPage } from './export-history';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
const EXPORTS = `${API_BASE}/api/v1/exports`;

/** Only the typed, known parts of a canonical error envelope; the server message is never kept. */
export interface ExportRequestError {
  status?: number;
  code?: string;
  correlationId?: string;
  fields: { field: string; code: string }[];
  /** FEAT-ADM-06: set only when the body is a CAPABILITY_DISABLED refusal (DATA_EXPORT off). */
  capability?: CapabilityOff;
}

/** One submitted export: the body and its Idempotency-Key travel together on every retry. */
export interface ExportCommand {
  body: CreateExportJobRequest;
  key: string;
}

export function isExportRequestError(error: unknown): error is ExportRequestError {
  return !!error && typeof error === 'object' && 'fields' in error;
}

function toRequestError(status: number | undefined, body: unknown): ExportRequestError {
  const envelope = (body && typeof body === 'object' ? body : {}) as {
    error?: { code?: unknown; fields?: unknown };
    meta?: { correlation_id?: unknown };
  };
  const fields: ExportRequestError['fields'] = [];
  const reported = Array.isArray(envelope.error?.fields) ? envelope.error.fields : [];
  for (const entry of reported as { field?: unknown; code?: unknown }[]) {
    if (typeof entry?.field === 'string' && typeof entry.code === 'string')
      fields.push({ field: entry.field, code: entry.code });
  }
  const code = envelope.error?.code;
  const correlationId = envelope.meta?.correlation_id;
  const capability = status === 403 ? capabilityOffOf(body) : null;
  return {
    status,
    code: typeof code === 'string' ? code : undefined,
    correlationId: typeof correlationId === 'string' ? correlationId : undefined,
    fields,
    ...(capability ? { capability } : {}),
  };
}

function authHeaders(extra: Record<string, string> = {}): Record<string, string> {
  const headers = { ...extra };
  const token = typeof window !== 'undefined' ? localStorage.getItem('shipde_session_ref') : null;
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

/**
 * Per-request options. `onForbidden` runs as soon as a 403 status line is known, before any body
 * is read, so a later abort (close, a newer request) can never discard a known 403 (D-B1-2).
 */
export interface RequestOptions {
  signal?: AbortSignal;
  onForbidden?: () => void;
}

async function send(url: string, init: RequestInit, signal?: AbortSignal): Promise<Response> {
  try {
    return await fetch(url, { ...init, cache: 'no-store', signal });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw toRequestError(undefined, null);
  }
}

/** Status first: a 403 is reported before the body, which may still be loading or be aborted. */
async function readJob(res: Response, options: RequestOptions): Promise<ExportJobItem> {
  if (res.status === 403) options.onForbidden?.();
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok) throw toRequestError(res.status, body);
  const data = (body as { data?: ExportJobItem } | null)?.data;
  if (!data || typeof data.id !== 'string' || typeof data.status !== 'string')
    throw toRequestError(res.status, body);
  return data;
}

/** A v4 UUID that also works outside secure contexts, where crypto.randomUUID is missing. */
export function newIdempotencyKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export async function createExport(
  command: ExportCommand,
  options: RequestOptions = {}
): Promise<ExportJobItem> {
  const res = await send(
    EXPORTS,
    {
      method: 'POST',
      headers: authHeaders({
        'Content-Type': 'application/json',
        'Idempotency-Key': command.key,
      }),
      body: JSON.stringify(command.body),
    },
    options.signal
  );
  return readJob(res, options);
}

export async function getExport(id: string, options: RequestOptions = {}): Promise<ExportJobItem> {
  const res = await send(
    `${EXPORTS}/${encodeURIComponent(id)}`,
    { headers: authHeaders() },
    options.signal
  );
  return readJob(res, options);
}

export async function listExportHistory(
  resource: ExportResource | '',
  cursor: string | null,
  signal: AbortSignal
): Promise<ExportHistoryPage> {
  const query = new URLSearchParams({ limit: '20' });
  if (resource) query.set('resource', resource);
  if (cursor) query.set('cursor', cursor);
  const res = await send(`${EXPORTS}?${query}`, { headers: authHeaders() }, signal);
  if (res.status === 401 || res.status === 403) throw toRequestError(res.status, null);
  const body: unknown = await res.json().catch(() => null);
  const page = res.ok ? decodeExportHistory(body) : null;
  if (!page) throw toRequestError(res.status, body);
  return page;
}

/**
 * Fetches the CSV with the session token; the browser never follows a server-supplied URL. A
 * download 403 needs its code, since `SCOPE_FORBIDDEN` keeps the dialog usable (D-B1-4); any
 * other 403, including one whose body is aborted or unreadable, reports forbidden (fail closed).
 */
export async function downloadExport(id: string, options: RequestOptions = {}): Promise<Blob> {
  const res = await send(
    `${EXPORTS}/${encodeURIComponent(id)}/download`,
    { headers: authHeaders() },
    options.signal
  );
  if (res.ok) {
    const contentType = res.headers.get('Content-Type')?.split(';', 1)[0]?.trim().toLowerCase();
    if (contentType !== 'text/csv') throw toRequestError(res.status, null);
    return res.blob();
  }
  const error = toRequestError(res.status, await res.json().catch(() => null));
  if (res.status === 403 && error.code !== 'SCOPE_FORBIDDEN') options.onForbidden?.();
  throw error;
}

/**
 * The caller's permission codes, resolved like the app shell does (GET /me + GET /roles): the
 * login response carries no permissions, so the stored user cannot gate the export.
 */
export async function loadPermissionCodes(signal: AbortSignal): Promise<string[]> {
  const [me, roles] = await Promise.all(
    ['me', 'roles'].map((path) =>
      fetch(`${API_BASE}/api/v1/${path}`, { headers: authHeaders(), cache: 'no-store', signal })
    )
  );
  if (!me.ok || !roles.ok) return [];
  const profile = (await me.json())?.data as ShellProfile | undefined;
  const list = (await roles.json())?.data?.roles as RoleConfiguration[] | undefined;
  return profile?.role && Array.isArray(list) ? resolveRolePermissions(profile, list) : [];
}
