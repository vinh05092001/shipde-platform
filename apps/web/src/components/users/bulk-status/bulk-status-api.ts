import { sessionFetch as fetch } from '@/lib/session-transport';
import {
  resolveRolePermissions,
  type RoleConfiguration,
  type ShellProfile,
} from '@/components/shell/navigation';
import { isUuid } from '../mfa-reset/mfa-reset-command';
import type {
  BulkStatusAction,
  BulkStatusCommand,
  ScopeChanges,
  ScopeGrants,
  UserBulkRequest,
} from './bulk-status-command';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

export type BulkStatusFailure =
  | 'unauthenticated'
  | 'forbidden'
  /** 400: the request was refused as a whole, nothing changed. */
  | 'rejected'
  | 'conflict'
  /** No usable answer, so the batch may or may not have been committed. */
  | 'unavailable';

/** Carries only a kind and a lookup code. Server text is never shown. */
export class BulkStatusError extends Error {
  constructor(
    readonly kind: BulkStatusFailure,
    readonly correlationId: string
  ) {
    super(kind);
    this.name = 'BulkStatusError';
  }
}

export interface BulkItemOutcome {
  id: string;
  ok: boolean;
  /** Set for a failed item, or ALREADY_ACTIVE for an activation that changed nothing. */
  code: string | null;
}

export interface BulkStatusResult {
  action: BulkStatusAction;
  items: BulkItemOutcome[];
  failedIds: string[];
  correlationId: string;
}

type Json = Record<string, unknown>;
const isRecord = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
/** Closed schema: every key is known and every required key is present. */
const shaped = (value: unknown, required: string[], optional: string[] = []): value is Json =>
  isRecord(value) &&
  required.every((key) => Object.hasOwn(value, key)) &&
  Object.keys(value).every((key) => required.includes(key) || optional.includes(key));

const SAFE_ID = /^[A-Za-z0-9._:-]{1,128}$/;
const CODE = /^[A-Z][A-Z0-9_]{0,63}$/;
const KIND_BY_STATUS: Record<number, BulkStatusFailure> = {
  400: 'rejected',
  401: 'unauthenticated',
  403: 'forbidden',
  409: 'conflict',
};

/**
 * iam:manage_users resolved the way the app shell does (GET /me + GET /roles). A 403 on either
 * status line calls `onForbidden` before any body is read; a 401 throws `unauthenticated`;
 * anything off-contract denies.
 */
export async function loadCanManageUsers(
  token: string,
  signal: AbortSignal,
  onForbidden: () => void,
  onScopeGrants?: (grants: ScopeGrants) => void
): Promise<boolean> {
  const init = {
    headers: { Authorization: `Bearer ${token}` },
    cache: 'no-store' as const,
    signal,
  };
  const get = (path: string) =>
    fetch(`${API_BASE}/api/v1/${path}`, init).then((answer) => {
      if (answer.status === 403) onForbidden();
      return answer;
    });
  const answers = await Promise.all([get('me'), get('roles')]);
  if (answers.some((answer) => answer.status === 401)) {
    throw new BulkStatusError('unauthenticated', 'web-load');
  }
  if (!answers.every((answer) => answer.status === 200)) return false;
  const [me, roles] = await Promise.all(answers.map((answer) => answer.json()));
  const profile: unknown = isRecord(me) ? me.data : null;
  const list: unknown = isRecord(roles) && isRecord(roles.data) ? roles.data.roles : null;
  if (!isRecord(profile) || typeof profile.role !== 'string' || !Array.isArray(list)) return false;
  // The contract sends a UUID or null; "" or a missing key would fall back to the system role.
  const customRole = profile.custom_role_id;
  if (!Object.hasOwn(profile, 'custom_role_id') || (customRole !== null && !isUuid(customRole))) {
    return false;
  }
  const wellTyped = list.every(
    (role) =>
      isRecord(role) &&
      typeof role.id === 'string' &&
      (role.code === null || typeof role.code === 'string') &&
      typeof role.is_system === 'boolean' &&
      Array.isArray(role.permissions) &&
      role.permissions.every((p: unknown) => isRecord(p) && typeof p.code === 'string')
  );
  if (!wellTyped) return false;
  const permissions = resolveRolePermissions(
    profile as unknown as ShellProfile,
    list as RoleConfiguration[]
  );
  const allowed = permissions.includes('iam:manage_users');
  if (allowed && onScopeGrants) {
    const grants = (value: unknown): string[] => {
      if (profile.role === 'OWNER') return ['*'];
      return Array.isArray(value)
        ? value.filter(
            (scope): scope is string =>
              typeof scope === 'string' && /^(?:[*]|[a-zA-Z0-9_-]{1,64})$/.test(scope)
          )
        : [];
    };
    onScopeGrants({
      store_scopes: grants(profile.store_scopes),
      warehouse_scopes: grants(profile.warehouse_scopes),
    });
  }
  return allowed;
}

function parseItem(
  raw: unknown,
  action: BulkStatusAction | 'export_csv',
  scopeChanges?: ScopeChanges
): BulkItemOutcome | null {
  if (!shaped(raw, ['id', 'status'], ['data', 'error']) || typeof raw.id !== 'string') return null;
  if (raw.status === 'FAILED') {
    const error = raw.error;
    if (Object.hasOwn(raw, 'data') || !shaped(error, ['code', 'message'])) return null;
    if (typeof error.code !== 'string' || typeof error.message !== 'string') return null;
    return { id: raw.id, ok: false, code: error.code };
  }
  if (raw.status !== 'SUCCEEDED' || Object.hasOwn(raw, 'error')) return null;
  const data = raw.data;
  if (action === 'export_csv') {
    return Object.hasOwn(raw, 'data') ? null : { id: raw.id, ok: true, code: null };
  }
  if (action === 'assign_scopes') {
    if (!shaped(data, ['id', 'store_scopes', 'warehouse_scopes'], ['note']) || data.id !== raw.id) {
      return null;
    }
    const valid = [data.store_scopes, data.warehouse_scopes].every(
      (values) => Array.isArray(values) && values.every((value) => typeof value === 'string')
    );
    if (!valid || (Object.hasOwn(data, 'note') && data.note !== 'UNCHANGED')) return null;
    if (
      !Object.entries(scopeChanges ?? {}).every(([field, values]) => sameIds(data[field], values))
    ) {
      return null;
    }
    return { id: raw.id, ok: true, code: data.note === 'UNCHANGED' ? data.note : null };
  }
  const expected = action === 'activate' ? 'active' : 'suspended';
  if (!shaped(data, ['id', 'status'], ['note']) || data.id !== raw.id || data.status !== expected) {
    return null;
  }
  if (!Object.hasOwn(data, 'note')) return { id: raw.id, ok: true, code: null };
  if (action !== 'activate' || data.note !== 'ALREADY_ACTIVE') return null;
  return { id: raw.id, ok: true, code: 'ALREADY_ACTIVE' };
}

const sameIds = (a: unknown, b: readonly string[]) =>
  Array.isArray(a) && a.length === b.length && a.every((id, index) => id === b[index]);

/** BulkActionResponse, checked strictly and bound to the command that was sent. */
function parseResult<Action extends BulkStatusAction | 'export_csv'>(
  body: unknown,
  requestedIds: readonly string[],
  action: Action,
  scopeChanges?: ScopeChanges
): (Omit<BulkStatusResult, 'action'> & { action: Action }) | null {
  if (!shaped(body, ['data', 'meta'])) return null;
  const { data, meta } = body;
  if (!shaped(meta, ['correlation_id'], ['timestamp'])) return null;
  const correlationId = meta.correlation_id;
  if (typeof correlationId !== 'string' || !SAFE_ID.test(correlationId)) return null;
  if (Object.hasOwn(meta, 'timestamp') && typeof meta.timestamp !== 'string') return null;
  const keys = ['batch_id', 'entity_type', 'action', 'total_count', 'success_count'];
  keys.push('failure_count', 'is_partial_failure', 'results', 'succeeded_ids', 'failed_ids');
  if (action === 'export_csv') keys.push('csv');
  if (!shaped(data, keys) || !isUuid(data.batch_id)) return null;
  if (data.entity_type !== 'users' || data.action !== action) return null;
  if (!Array.isArray(data.results)) return null;
  const items = data.results.map((raw) => parseItem(raw, action, scopeChanges));
  if (items.some((item) => item === null)) return null;
  const outcomes = items as BulkItemOutcome[];
  const ids = outcomes.map((item) => item.id);
  const asked = new Set(requestedIds);
  // Exactly one outcome per sent id: no id twice (say SUCCEEDED and FAILED), none missing.
  if (ids.length !== asked.size || new Set(ids).size !== ids.length) return null;
  if (!ids.every((id) => asked.has(id))) return null;
  const succeeded = outcomes.filter((item) => item.ok).map((item) => item.id);
  const failed = outcomes.filter((item) => !item.ok).map((item) => item.id);
  if (!sameIds(data.succeeded_ids, succeeded) || !sameIds(data.failed_ids, failed)) return null;
  if (data.total_count !== ids.length || data.success_count !== succeeded.length) return null;
  if (data.failure_count !== failed.length) return null;
  if (data.is_partial_failure !== (succeeded.length > 0 && failed.length > 0)) return null;
  return { action, items: outcomes, failedIds: failed, correlationId };
}

/**
 * POST /api/v1/bulk-actions with the command's fixed body and Idempotency-Key. A 403 calls
 * `onForbidden` as soon as the status line is known, even if the caller aborts afterwards.
 */
async function requestUserBulk(
  token: string,
  command: UserBulkRequest,
  signal: AbortSignal,
  onForbidden: () => void
) {
  let response: Response;
  try {
    response = await fetch(`${API_BASE}/api/v1/bulk-actions`, {
      method: 'POST',
      cache: 'no-store',
      signal,
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': command.idempotencyKey,
      },
      body: command.body,
    });
  } catch (error) {
    if (signal.aborted) throw error;
    throw new BulkStatusError('unavailable', command.requestId);
  }
  if (response.status === 403) onForbidden();
  const failure = response.ok ? null : (KIND_BY_STATUS[response.status] ?? 'unavailable');
  const body: unknown = await response.json().catch(() => null);
  if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
  const fromMeta = isRecord(body) && isRecord(body.meta) ? body.meta.correlation_id : null;
  const fromHeader = response.headers.get('x-correlation-id');
  const correlationId =
    typeof fromMeta === 'string' && SAFE_ID.test(fromMeta)
      ? fromMeta
      : fromHeader && SAFE_ID.test(fromHeader)
        ? fromHeader
        : command.requestId;
  if (failure) throw new BulkStatusError(failure, correlationId);
  if (response.status !== 200) throw new BulkStatusError('unavailable', correlationId);
  return { body: body as unknown, correlationId };
}

export async function postBulkStatus(
  token: string,
  command: BulkStatusCommand,
  signal: AbortSignal,
  onForbidden: () => void
): Promise<BulkStatusResult> {
  const { body, correlationId } = await requestUserBulk(token, command, signal, onForbidden);
  const result = parseResult(body, command.ids, command.action, command.scopeChanges);
  if (!result) throw new BulkStatusError('unavailable', correlationId);
  return result;
}

export async function postUserExport(
  token: string,
  command: UserBulkRequest,
  signal: AbortSignal,
  onForbidden: () => void
) {
  const { body, correlationId } = await requestUserBulk(token, command, signal, onForbidden);
  const result = parseResult(body, command.ids, 'export_csv');
  const data = isRecord(body) && isRecord(body.data) ? body.data : null;
  if (!result || typeof data?.csv !== 'string' || !data.csv) {
    throw new BulkStatusError('unavailable', correlationId);
  }
  return { ...result, csv: data.csv };
}

export const isDisplayableCode = (code: string | null): code is string => !!code && CODE.test(code);
