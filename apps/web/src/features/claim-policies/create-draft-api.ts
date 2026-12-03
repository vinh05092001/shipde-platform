import type { ClaimPolicy } from '@shipde/contracts';
import {
  resolveRolePermissions,
  type RoleConfiguration,
  type ShellProfile,
} from '@/components/shell/navigation';
import { decodeCreated, isDraftField, type DraftCommand, type DraftField } from './draft-command';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
export const AUTHOR_PERMISSION = 'reconciliation:author_rate_policy';

/**
 * `rejected` (400) and `conflict` (409) prove nothing was written and settle the command.
 * `unavailable` covers every other answer: the draft may or may not exist (D22).
 */
export type CreateFailure = 'rejected' | 'conflict' | 'forbidden' | 'session' | 'unavailable';

export class CreateDraftError extends Error {
  constructor(
    readonly kind: CreateFailure,
    readonly correlationId: string,
    /** Field names the API reported on a 400, limited to the form's own fields. */
    readonly fields: readonly DraftField[] = []
  ) {
    super(kind);
    this.name = 'CreateDraftError';
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** Decided from the status line alone, before the body is read. */
function failureOf(status: number): CreateFailure | null {
  if (status === 201) return null;
  if (status === 400) return 'rejected';
  if (status === 409) return 'conflict';
  if (status === 403) return 'forbidden';
  if (status === 401) return 'session';
  return 'unavailable';
}

function correlationOf(body: unknown, response: Response, fallback: string) {
  const meta = isRecord(body) && isRecord(body.meta) ? body.meta.correlation_id : null;
  if (typeof meta === 'string' && meta !== '') return meta;
  return response.headers.get('x-correlation-id') || fallback;
}

function fieldsOf(body: unknown): DraftField[] {
  const error = isRecord(body) ? body.error : null;
  const list = isRecord(error) && Array.isArray(error.fields) ? error.fields : [];
  return list.flatMap((item) => (isRecord(item) && isDraftField(item.field) ? [item.field] : []));
}

/**
 * POST /api/v1/policies/claims with the command's frozen body. `onStatus` runs as soon as the
 * status line arrives, so a 403 locks the form even if the body never comes.
 */
export async function postClaimPolicy(
  token: string,
  command: DraftCommand,
  signal: AbortSignal,
  /** Gets the status and the header correlation id, if any, before the body is read. */
  onStatus: (status: number, headerCorrelation: string | null) => void
): Promise<{ policy: ClaimPolicy; correlationId: string }> {
  let response: Response;
  try {
    response = await fetch(`${API_BASE}/api/v1/policies/claims`, {
      method: 'POST',
      cache: 'no-store',
      signal,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: command.json,
    });
  } catch (error) {
    if (signal.aborted) throw error;
    throw new CreateDraftError('unavailable', command.requestId);
  }
  const failure = failureOf(response.status);
  onStatus(response.status, response.headers.get('x-correlation-id') || null);
  const body: unknown = await response.json().catch(() => null);
  if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
  const correlationId = correlationOf(body, response, command.requestId);
  if (failure) {
    throw new CreateDraftError(
      failure,
      correlationId,
      failure === 'rejected' ? fieldsOf(body) : []
    );
  }
  const meta = isRecord(body) && isRecord(body.meta) ? body.meta.correlation_id : null;
  const policy = isRecord(body) ? decodeCreated(body.data, command) : null;
  if (typeof meta !== 'string' || meta === '' || !policy) {
    throw new CreateDraftError('unavailable', correlationId);
  }
  return { policy, correlationId };
}

export type AuthorAccess = 'allowed' | 'denied' | 'unknown';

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

/**
 * Whether the create action is offered, resolved the way the app shell does: GET /me and
 * /roles, then the role's permission codes. The API still decides; this only hides the action.
 */
export async function loadAuthorAccess(token: string, signal: AbortSignal): Promise<AuthorAccess> {
  try {
    const init: RequestInit = {
      cache: 'no-store',
      signal,
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
    };
    const [me, roles] = await Promise.all([
      fetch(`${API_BASE}/api/v1/me`, init),
      fetch(`${API_BASE}/api/v1/roles`, init),
    ]);
    if (me.status === 403 || roles.status === 403) return 'denied';
    if (me.status !== 200 || roles.status !== 200) return 'unknown';
    const profile: unknown = await me.json().then((b: unknown) => (isRecord(b) ? b.data : null));
    const data: unknown = await roles.json().then((b: unknown) => (isRecord(b) ? b.data : null));
    const list = isRecord(data) ? data.roles : null;
    if (!isProfile(profile) || !Array.isArray(list) || !list.every(isRole)) return 'unknown';
    return resolveRolePermissions(profile, list).includes(AUTHOR_PERMISSION) ? 'allowed' : 'denied';
  } catch (error) {
    if (signal.aborted) throw error;
    return 'unknown';
  }
}
