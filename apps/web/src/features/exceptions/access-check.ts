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

/** The /me profile the shell resolves permissions from, or null when off-contract. */
function profileOf(body: unknown): ShellProfile | null {
  const profile: unknown = isRecord(body) ? body.data : null;
  const custom = isRecord(profile) ? profile.custom_role_id : null;
  if (
    !isRecord(profile) ||
    typeof profile.role !== 'string' ||
    (custom !== undefined && custom !== null && typeof custom !== 'string')
  )
    return null;
  return profile as unknown as ShellProfile;
}

/** The /roles list, or null when off-contract. */
function rolesOf(body: unknown): RoleConfiguration[] | null {
  const data = isRecord(body) ? body.data : null;
  const list: unknown = isRecord(data) ? data.roles : null;
  return isRoleList(list) ? list : null;
}

/** Builds the status-line handler for one HTTP request: its own request id and client fallback. */
export type ReportFor = (request: string, fallback: string) => OnStatus;

/**
 * Called once per 401 or 403 as soon as THAT request's body has been read, with its own request id
 * and the lookup code its body (then header, then its own fallback) names, so the owner of the
 * session-end record or the lock can fill the code its status line lacked (D10 `replacesLookup`).
 * It never waits for the other request (review round 7).
 */
export type OnDenial = (status: 401 | 403, request: string, error: WorkboxError) => void;

/**
 * The access check's answer. `error` carries the lookup code of the request that decided a 401,
 * 403 or failure (`request` is its id): the server's body code, then its header, then that
 * request's own client fallback. A missing permission on two good answers has no error.
 */
export interface AccessCheck {
  answer: Access;
  request: string | null;
  error: WorkboxError | null;
}

interface Settled<T> {
  request: string;
  /** This request's lookup code: its body's, then its header's, then its own client fallback. */
  lookup: { id: string; server: boolean };
  /** The answer this request alone decides, or null when it answered 200 on-contract. */
  failure: Exclude<Access, 'allowed'> | null;
  value: T | null;
}

const failureOf = (status: number | undefined): Exclude<Access, 'allowed'> =>
  status === 401 ? 'session' : status === 403 ? 'forbidden' : 'unavailable';

const decided = (by: Settled<unknown>, answer: Exclude<Access, 'allowed'>): AccessCheck => ({
  answer,
  request: by.request,
  error: new WorkboxError(answer, by.lookup.id, by.lookup.server),
});

/**
 * Permissions resolved the way the app shell does: GET /me and /roles, then the role's codes. They
 * are two HTTP requests, so each gets its own request id and fallback code from `reportFor` (D10:
 * a later answer may only fill in its own request's lookup code). Each reports its own status line
 * and is never cancelled before it (fetchStatusFirst), so a 401 or 403 takes effect even when the
 * check was superseded. Each request is settled on its own: its denial body goes to `onDenial` at
 * once, and the first request that fails decides the answer with its own lookup code, without
 * waiting for the other (review round 7). Only `allowed` and a missing permission need both.
 */
export async function loadAccess(
  token: string,
  stale: AbortSignal,
  reportFor: ReportFor,
  onDenial: OnDenial = () => {}
): Promise<AccessCheck> {
  const send = async <T>(path: string, decode: (body: unknown) => T | null) => {
    const [request, fallback] = [clientRequestId(), clientRequestId()];
    const url = `${API_BASE}/api/v1/${path}`;
    const response = await fetchStatusFirst(url, token, stale, reportFor(request, fallback)).catch(
      () => null
    );
    const body: unknown = response ? await response.json().catch(() => null) : null;
    const lookup = response
      ? correlationOf(body, response, fallback)
      : { id: fallback, server: false };
    const value = response?.status === 200 ? decode(body) : null;
    const settled: Settled<T> = {
      request,
      lookup,
      failure: value === null ? failureOf(response?.status) : null,
      value,
    };
    // This request's own denial body, at once: never held back by the other request (round 7).
    const status = response?.status;
    if (status === 401 || status === 403)
      onDenial(status, request, new WorkboxError(failureOf(status), lookup.id, lookup.server));
    return settled;
  };
  const me = send('me', profileOf);
  const roles = send('roles', rolesOf);
  /** Resolves with this request once it has failed; never resolves when it succeeded. */
  const failed = (settled: Promise<Settled<unknown>>) =>
    settled.then((s) => (s.failure ? [s] : new Promise<never>(() => {})));
  const settled = await Promise.race([failed(me), failed(roles), Promise.all([me, roles])]);
  // The first request to fail decides with its own lookup code; /me first when both have.
  const by = settled.find((s) => s.failure);
  if (by?.failure) return decided(by, by.failure);
  const [profile, list] = [(await me).value, (await roles).value];
  if (!profile || !list) return decided(await roles, 'unavailable');
  try {
    const granted = resolveRolePermissions(profile, list);
    if (granted.includes(PERMISSION)) return { answer: 'allowed', request: null, error: null };
    return { answer: 'forbidden', request: null, error: null };
  } catch {
    return decided(await roles, 'unavailable');
  }
}
