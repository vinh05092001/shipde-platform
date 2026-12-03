import {
  resolveRolePermissions,
  type RoleConfiguration,
  type ShellProfile,
} from '@/components/shell/navigation';
import {
  API_BASE,
  type OnStatus,
  PERMISSION,
  WorkboxError,
  clientRequestId,
  correlationOf,
  fetchStatusFirst,
  isRecord,
} from './exceptions-api';

export type Access = 'allowed' | 'forbidden' | 'session' | 'unavailable';

const isRoleList = (list: unknown): list is RoleConfiguration[] =>
  Array.isArray(list) &&
  list.every(
    (role) =>
      isRecord(role) &&
      typeof role.id === 'string' &&
      (role.code === null || typeof role.code === 'string') &&
      typeof role.is_system === 'boolean' &&
      Array.isArray(role.permissions) &&
      role.permissions.every((p: unknown) => isRecord(p) && typeof p.code === 'string')
  );

/** Builds the status-line handler for one HTTP request: its own request id and client fallback. */
export type ReportFor = (request: string, fallback: string) => OnStatus;

/**
 * The access check's answer. `error` carries the lookup code of the request that decided a 401,
 * 403 or failure (`request` is its id): the server's body code, then its header, then that
 * request's own client fallback. A missing permission on two good answers has no error.
 */
export interface AccessCheck {
  answer: Access;
  request: string | null;
  error: WorkboxError | null;
  /**
   * Every 401 or 403 the check got, each with its own request id and the code its body named, so
   * the request that owns the session-end record or the lock can fill a code its status line
   * lacked (D10 `replacesLookup`), whichever of /me and /roles answered first.
   */
  denials: Array<{ status: 401 | 403; request: string; error: WorkboxError }>;
}

interface AccessRequest {
  request: string;
  fallback: string;
  /** Null when the request failed before any status line (network error). */
  response: Response | null;
  body: unknown;
}

/**
 * Permissions resolved the way the app shell does: GET /me and /roles, then the role's codes. They
 * are two HTTP requests, so each gets its own request id and fallback code from `reportFor` (D10:
 * a later answer may only fill in its own request's lookup code). Each reports its own status line
 * and is never cancelled before it (fetchStatusFirst), so a 401 or 403 takes effect even when the
 * check was superseded. Every answer other than `allowed` keeps the lookup code of the request
 * that decided it (review round 6); /me decides when both failed the same way.
 */
export async function loadAccess(
  token: string,
  stale: AbortSignal,
  reportFor: ReportFor
): Promise<AccessCheck> {
  const send = async (path: string): Promise<AccessRequest> => {
    const [request, fallback] = [clientRequestId(), clientRequestId()];
    const url = `${API_BASE}/api/v1/${path}`;
    const response = await fetchStatusFirst(url, token, stale, reportFor(request, fallback)).catch(
      () => null
    );
    const body: unknown = response ? await response.json().catch(() => null) : null;
    return { request, fallback, response, body };
  };
  const [me, roles] = await Promise.all([send('me'), send('roles')]);
  const both = [me, roles];
  const errorOf = (kind: Exclude<Access, 'allowed'>, by: AccessRequest) => {
    const lookup = by.response
      ? correlationOf(by.body, by.response, by.fallback)
      : { id: by.fallback, server: false };
    return new WorkboxError(kind, lookup.id, lookup.server);
  };
  const denials: AccessCheck['denials'] = [];
  for (const r of both) {
    const status = r.response?.status;
    if (status === 401) denials.push({ status, request: r.request, error: errorOf('session', r) });
    if (status === 403)
      denials.push({ status, request: r.request, error: errorOf('forbidden', r) });
  }
  const decide = (answer: Exclude<Access, 'allowed'>, by: AccessRequest): AccessCheck => ({
    answer,
    request: by.request,
    error: errorOf(answer, by),
    denials,
  });
  const by = (status: number) => both.find((r) => r.response?.status === status);
  const unauthorized = by(401);
  if (unauthorized) return decide('session', unauthorized);
  const denied = by(403);
  if (denied) return decide('forbidden', denied);
  const failed = both.find((r) => r.response?.status !== 200);
  if (failed) return decide('unavailable', failed);
  const profile: unknown = isRecord(me.body) ? me.body.data : null;
  const custom = isRecord(profile) ? profile.custom_role_id : null;
  if (
    !isRecord(profile) ||
    typeof profile.role !== 'string' ||
    (custom !== undefined && custom !== null && typeof custom !== 'string')
  )
    return decide('unavailable', me);
  const data = isRecord(roles.body) ? roles.body.data : null;
  const list: unknown = isRecord(data) ? data.roles : null;
  if (!isRoleList(list)) return decide('unavailable', roles);
  try {
    const granted = resolveRolePermissions(profile as unknown as ShellProfile, list);
    if (granted.includes(PERMISSION))
      return { answer: 'allowed', request: null, error: null, denials };
    return { answer: 'forbidden', request: null, error: null, denials };
  } catch {
    return decide('unavailable', roles);
  }
}
