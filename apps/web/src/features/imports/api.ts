import type {
  ImportDetailResponse,
  ImportRow,
  ImportRowIssue,
  ImportSummary,
  ListImportRowsResponse,
  ListImportsResponse,
} from '@shipde/contracts';
import {
  IMPORT_LIST_LIMIT,
  IMPORT_ROWS_LIMIT,
  type FrozenUploadCommand,
  type ImportErrorField,
  type ImportRequestError,
  type RowStatusFilter,
  type SafeImportDetail,
  type SafeImportRow,
} from './import-state';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

function buildAuthHeaders(extra: Record<string, string> = {}): Record<string, string> {
  const headers: Record<string, string> = { ...extra };
  const token = typeof window !== 'undefined' ? localStorage.getItem('shipde_token') : null;
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

/** Keeps only safe error envelope fields (code, next_action, correlation_id, field/code pairs). */
export function toImportRequestError(
  status: number | undefined,
  body: unknown,
  malformed = false
): ImportRequestError {
  const env = (body && typeof body === 'object' ? body : {}) as {
    error?: { code?: unknown; next_action?: unknown; fields?: unknown };
    meta?: { correlation_id?: unknown };
  };
  const fields: ImportErrorField[] = [];
  if (Array.isArray(env.error?.fields)) {
    for (const item of env.error.fields as { field?: unknown; code?: unknown }[]) {
      if (typeof item?.field === 'string' && typeof item?.code === 'string') {
        fields.push({ field: item.field, code: item.code });
      }
    }
  }
  const corr = env.meta?.correlation_id;
  return {
    isImportRequestError: true,
    status,
    code: typeof env.error?.code === 'string' ? env.error.code : undefined,
    nextAction: typeof env.error?.next_action === 'string' ? env.error.next_action : undefined,
    correlationId: typeof corr === 'string' && corr.trim().length > 0 ? corr.trim() : undefined,
    fields,
    malformed: malformed || undefined,
  };
}

export function isImportRequestError(error: unknown): error is ImportRequestError {
  return (
    Boolean(error) &&
    typeof error === 'object' &&
    (error as { isImportRequestError?: unknown }).isImportRequestError === true
  );
}

async function readErrorResponse(res: Response): Promise<ImportRequestError> {
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  return toImportRequestError(res.status, body);
}

async function parseJsonOrThrowMalformed(res: Response): Promise<unknown> {
  try {
    return await res.json();
  } catch {
    throw toImportRequestError(res.status, null, true);
  }
}

function isSummary(value: unknown): value is ImportSummary {
  if (!value || typeof value !== 'object') return false;
  const item = value as Record<string, unknown>;
  return (
    typeof item.id === 'string' &&
    typeof item.file_name === 'string' &&
    typeof item.status === 'string' &&
    typeof item.revision === 'number'
  );
}

function normalizeIssues(rawIssues: unknown): ImportRowIssue[] {
  if (!Array.isArray(rawIssues)) return [];
  const safe: ImportRowIssue[] = [];
  for (const item of rawIssues as Record<string, unknown>[]) {
    if (
      item &&
      typeof item === 'object' &&
      typeof item.code === 'string' &&
      typeof item.message === 'string' &&
      (item.severity === 'BLOCKING' || item.severity === 'WARNING')
    ) {
      safe.push({
        field: typeof item.field === 'string' ? item.field : null,
        code: item.code,
        message: item.message,
        severity: item.severity,
      });
    }
  }
  return safe;
}

/** Strips raw_data and normalized_data at the API boundary so row PII never enters UI state. */
function toSafeRow(row: ImportRow): SafeImportRow | null {
  if (
    !row ||
    typeof row !== 'object' ||
    typeof row.id !== 'string' ||
    typeof row.import_id !== 'string' ||
    typeof row.row_number !== 'number' ||
    (row.status !== 'VALID' && row.status !== 'ERROR' && row.status !== 'WARNING')
  ) {
    return null;
  }
  return {
    id: row.id,
    import_id: row.import_id,
    row_number: row.row_number,
    status: row.status,
    scope_identifier: typeof row.scope_identifier === 'string' ? row.scope_identifier : null,
    issues: normalizeIssues(row.issues ?? row.issues_json),
    created_at: typeof row.created_at === 'string' ? row.created_at : '',
  };
}

function parseDetailPayload(res: Response, body: unknown): SafeImportDetail {
  const data = (body as ImportDetailResponse | null)?.data;
  if (
    !data ||
    !isSummary(data.import) ||
    !Array.isArray(data.revisions) ||
    !data.revisions.every(isSummary)
  ) {
    throw toImportRequestError(res.status, body, true);
  }
  return { import: data.import, revisions: data.revisions };
}

async function safeFetch(url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, { ...init, cache: 'no-store' });
  } catch (error) {
    if (init.signal?.aborted) throw error;
    throw toImportRequestError(undefined, null);
  }
}

export async function listBranchImports(
  params: { limit?: number; offset?: number } = {},
  signal?: AbortSignal
): Promise<{ items: ImportSummary[]; total: number }> {
  const qs = new URLSearchParams({
    template_type: 'branches',
    limit: String(params.limit ?? IMPORT_LIST_LIMIT),
    offset: String(params.offset ?? 0),
  });
  const res = await safeFetch(`${API_BASE}/api/v1/imports?${qs.toString()}`, {
    method: 'GET',
    headers: buildAuthHeaders(),
    signal,
  });
  if (!res.ok) throw await readErrorResponse(res);
  const body = await parseJsonOrThrowMalformed(res);
  const env = body as ListImportsResponse | null;
  if (
    !env ||
    !Array.isArray(env.data) ||
    !env.data.every(isSummary) ||
    typeof env.meta?.total !== 'number'
  ) {
    throw toImportRequestError(res.status, body, true);
  }
  return { items: env.data, total: env.meta.total };
}

export async function downloadBranchTemplate(
  signal?: AbortSignal
): Promise<{ blob: Blob; fileName: string }> {
  const res = await safeFetch(`${API_BASE}/api/v1/imports/templates/branches?format=csv`, {
    method: 'GET',
    headers: buildAuthHeaders(),
    signal,
  });
  if (res.status !== 200) throw await readErrorResponse(res);
  try {
    return { blob: await res.blob(), fileName: 'branches-template.csv' };
  } catch {
    throw toImportRequestError(res.status, null, true);
  }
}

export function triggerCsvDownload(blob: Blob, fileName: string): void {
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(objectUrl), 0);
}

export async function uploadBranchImport(
  command: FrozenUploadCommand,
  signal?: AbortSignal
): Promise<{ status: 200 | 202; detail: SafeImportDetail }> {
  const res = await safeFetch(`${API_BASE}/api/v1/imports/upload`, {
    method: 'POST',
    headers: buildAuthHeaders({
      'Content-Type': 'application/json',
      'Idempotency-Key': command.idempotencyKey,
    }),
    body: JSON.stringify(command.body),
    signal,
  });
  if (res.status !== 200 && res.status !== 202) throw await readErrorResponse(res);
  const body = await parseJsonOrThrowMalformed(res);
  return { status: res.status as 200 | 202, detail: parseDetailPayload(res, body) };
}

export async function getBranchImportDetail(
  id: string,
  signal?: AbortSignal
): Promise<SafeImportDetail> {
  const res = await safeFetch(`${API_BASE}/api/v1/imports/${encodeURIComponent(id)}`, {
    method: 'GET',
    headers: buildAuthHeaders(),
    signal,
  });
  if (!res.ok) throw await readErrorResponse(res);
  return parseDetailPayload(res, await parseJsonOrThrowMalformed(res));
}

export async function listBranchImportRows(
  id: string,
  params: { status?: RowStatusFilter; page?: number; limit?: number } = {},
  signal?: AbortSignal
): Promise<{ rows: SafeImportRow[]; total: number; page: number; limit: number }> {
  const page = params.page ?? 1;
  const limit = params.limit ?? IMPORT_ROWS_LIMIT;
  const qs = new URLSearchParams({ page: String(page), limit: String(limit) });
  if (params.status) qs.set('status', params.status);
  const res = await safeFetch(
    `${API_BASE}/api/v1/imports/${encodeURIComponent(id)}/rows?${qs.toString()}`,
    { method: 'GET', headers: buildAuthHeaders(), signal }
  );
  if (!res.ok) throw await readErrorResponse(res);
  const body = await parseJsonOrThrowMalformed(res);
  const env = body as ListImportRowsResponse | null;
  if (!env || !Array.isArray(env.data) || typeof env.meta?.total !== 'number') {
    throw toImportRequestError(res.status, body, true);
  }
  const rows: SafeImportRow[] = [];
  for (const rawRow of env.data as ImportRow[]) {
    const safeRow = toSafeRow(rawRow);
    if (!safeRow) throw toImportRequestError(res.status, body, true);
    rows.push(safeRow);
  }
  return {
    rows,
    total: env.meta.total,
    page: typeof env.meta.page === 'number' ? env.meta.page : page,
    limit: typeof env.meta.limit === 'number' ? env.meta.limit : limit,
  };
}
