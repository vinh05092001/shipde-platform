import type { ImportTemplateType } from '@shipde/contracts';
import {
  type RoleConfiguration,
  type ShellProfile,
  resolveRolePermissions,
} from '@/components/shell/navigation';
import { decodeImportResult, readJson, request, toImportRequestError } from './api';
import type { ImportRequestError, ImportResult } from './import-state';

/** The permission every /imports route requires (FEAT-COM-04 human decision 3). */
export const IMPORT_PERMISSION = 'iam:shop_config';
export const HISTORY_LIMIT = 20;

/** One history entry: the rendered validation fields plus its id and creation time. */
export type ImportHistoryItem = ImportResult & { readonly id: string; readonly created_at: string };
export type ImportHistoryPage = {
  readonly items: readonly ImportHistoryItem[];
  readonly total: number;
};

export type ImportAccess =
  | { readonly answer: 'allowed' }
  | { readonly answer: 'forbidden'; readonly error?: ImportRequestError }
  | { readonly answer: 'session' | 'unavailable'; readonly error: ImportRequestError };

type Json = Record<string, unknown>;
const isRecord = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isCount = (value: unknown): value is number =>
  Number.isSafeInteger(value) && Number(value) >= 0;
const ignoreStatus = () => {};

const isProfile = (v: unknown): v is ShellProfile =>
  isRecord(v) &&
  typeof v.role === 'string' &&
  (v.custom_role_id === undefined ||
    v.custom_role_id === null ||
    typeof v.custom_role_id === 'string');
const isRole = (v: unknown): v is RoleConfiguration =>
  isRecord(v) &&
  typeof v.id === 'string' &&
  (v.code === null || typeof v.code === 'string') &&
  typeof v.is_system === 'boolean' &&
  Array.isArray(v.permissions) &&
  v.permissions.every((p: unknown) => isRecord(p) && typeof p.code === 'string');

/** GetMeResponse `data` and RolesResponse `data.roles`; anything else is off-contract (null). */
export function resolveImportAccess(me: unknown, roles: unknown): boolean | null {
  const profile = isRecord(me) ? me.data : null;
  const data = isRecord(roles) ? roles.data : null;
  const list = isRecord(data) ? data.roles : null;
  if (!isProfile(profile) || !Array.isArray(list) || !list.every(isRole)) return null;
  return resolveRolePermissions(profile, list).includes(IMPORT_PERMISSION);
}

async function getJson(path: string, token: string) {
  try {
    const res = await request(path, { method: 'GET' }, token, ignoreStatus);
    return { status: res.status, body: await readJson(res) };
  } catch {
    return { status: undefined, body: null };
  }
}

/**
 * The pre-gate, resolved the way the app shell does (D-B1b-1): GET /me and /roles in parallel,
 * then the role's codes. A 401 from either is `session`, a 403 `forbidden`; any other failure or
 * an off-contract 200 is `unavailable` (error with retry), never a grant.
 */
export async function loadImportAccess(token: string): Promise<ImportAccess> {
  const [me, roles] = await Promise.all([
    getJson('/api/v1/me', token),
    getJson('/api/v1/roles', token),
  ]);
  const answers = [me, roles];
  const failed = (status: number) => answers.find((a) => a.status === status);
  const session = failed(401);
  if (session) return { answer: 'session', error: toImportRequestError(401, session.body) };
  const denied = failed(403);
  if (denied) return { answer: 'forbidden', error: toImportRequestError(403, denied.body) };
  const broken = answers.find((a) => a.status !== 200);
  if (broken)
    return { answer: 'unavailable', error: toImportRequestError(broken.status, broken.body) };
  const granted = resolveImportAccess(me.body, roles.body);
  if (granted === null)
    return { answer: 'unavailable', error: toImportRequestError(200, roles.body, true) };
  return granted ? { answer: 'allowed' } : { answer: 'forbidden' };
}

/** One ImportSummary as a history item (also each detail revision); null when off-contract. */
export function decodeHistoryItem(
  raw: unknown,
  templateType: ImportTemplateType = 'branches'
): ImportHistoryItem | null {
  const result = decodeImportResult(raw, templateType);
  if (!result || !isRecord(raw)) return null;
  // decodeImportResult has already checked id (UUID) and created_at (RFC 3339).
  return Object.freeze({ ...result, id: raw.id as string, created_at: raw.created_at as string });
}

/** ListImportsResponse, decoded strictly (D-B1b-3): any off-contract item fails the answer. */
export function decodeImportList(
  body: unknown,
  templateType: ImportTemplateType = 'branches'
): ImportHistoryPage | null {
  if (!isRecord(body) || body.success !== true || !Array.isArray(body.data)) return null;
  const meta = isRecord(body.meta) ? body.meta : null;
  if (!meta || typeof meta.correlation_id !== 'string' || !isCount(meta.total)) return null;
  const items: ImportHistoryItem[] = [];
  for (const raw of body.data) {
    const item = decodeHistoryItem(raw, templateType);
    if (!item) return null;
    items.push(item);
  }
  return { items, total: meta.total as number };
}

/** The requested page of branch imports, newest first. */
export async function listBranchImports(
  token: string,
  offset = 0,
  templateType: ImportTemplateType = 'branches'
): Promise<ImportHistoryPage> {
  const query = `template_type=${templateType}&limit=${HISTORY_LIMIT}&offset=${offset}`;
  const res = await request(`/api/v1/imports?${query}`, { method: 'GET' }, token, ignoreStatus);
  const body = await readJson(res);
  if (res.status !== 200) throw toImportRequestError(res.status, body);
  const page = decodeImportList(body, templateType);
  if (!page || page.items.length > HISTORY_LIMIT)
    throw toImportRequestError(res.status, body, true);
  return page;
}

/** The branch CSV template as a Blob, fetched with the bearer token (D-B1b-5). */
export async function fetchBranchTemplate(
  token: string,
  templateType: ImportTemplateType = 'branches'
): Promise<Blob> {
  const res = await request(
    `/api/v1/imports/templates/${templateType}?format=csv`,
    { method: 'GET' },
    token,
    ignoreStatus
  );
  if (res.status !== 200) throw toImportRequestError(res.status, await readJson(res));
  try {
    return await res.blob();
  } catch {
    throw toImportRequestError(res.status, null, true);
  }
}

/** Safe client text for a failed history load or template download: never server text. */
export function historyErrorMessage(error: ImportRequestError, what: string): string {
  if (error.status === undefined) return `Không kết nối được máy chủ nên chưa ${what}.`;
  if (error.malformed) return `Máy chủ trả về dữ liệu không hợp lệ nên chưa ${what}.`;
  return `Máy chủ chưa xử lý được yêu cầu (HTTP ${error.status}) nên chưa ${what}.`;
}
