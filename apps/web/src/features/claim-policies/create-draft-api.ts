import type { ClaimPolicy } from '@shipde/contracts';
import {
  resolveRolePermissions,
  type RoleConfiguration,
  type ShellProfile,
} from '@/components/shell/navigation';
import { decodeCreated, isDraftField, type DraftCommand, type DraftField } from './draft-command';
import { clientRequestId as clientId } from './claim-policies-api';
import { sessionRequest, type SessionAnswer } from './session-request';
export const AUTHOR_PERMISSION = 'reconciliation:author_rate_policy';

/**
 * `rejected` (400) and `conflict` (409) prove nothing was written and settle the command.
 * `unavailable` covers every other answer: the draft may or may not exist (D22).
 */
export type CreateFailure =
  | 'rejected'
  | 'conflict'
  | 'forbidden'
  | 'session'
  | 'replaced'
  | 'unavailable';

export class CreateDraftError extends Error {
  constructor(
    readonly kind: CreateFailure,
    readonly correlationId: string,
    /** Field names the API reported on a 400, limited to the form's own fields. */
    readonly fields: readonly DraftField[] = [],
    /** For `replaced`: the POST went out before the swap was seen, so a draft may exist. */
    readonly sent = false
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

function correlationOf(answer: SessionAnswer, fallback: string) {
  const { body } = answer;
  const meta = isRecord(body) && isRecord(body.meta) ? body.meta.correlation_id : null;
  if (typeof meta === 'string' && meta !== '') return meta;
  return answer.headerCorrelation || fallback;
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
  let answer: SessionAnswer;
  try {
    answer = await sessionRequest(token, '/api/v1/policies/claims', {
      method: 'POST',
      body: command.json,
      signal,
      onStatus,
    });
  } catch (error) {
    if (signal.aborted) throw error;
    throw new CreateDraftError('unavailable', command.requestId);
  }
  const correlationId = correlationOf(answer, command.requestId);
  if (answer.outcome === 'replaced')
    throw new CreateDraftError('replaced', correlationId, [], answer.status !== null);
  if (answer.outcome === 'expired') throw new CreateDraftError('session', correlationId);
  const failure = failureOf(answer.status ?? 0);
  if (failure) {
    throw new CreateDraftError(
      failure,
      correlationId,
      failure === 'rejected' ? fieldsOf(answer.body) : []
    );
  }
  const { body } = answer;
  const meta = isRecord(body) && isRecord(body.meta) ? body.meta.correlation_id : null;
  const policy = isRecord(body) ? decodeCreated(body.data, command) : null;
  if (typeof meta !== 'string' || meta === '' || !policy) {
    throw new CreateDraftError('unavailable', correlationId);
  }
  return { policy, correlationId };
}

/** `replaced`: another tab signed in; `expired`: a 401 for the stored token (D22). */
export type AuthorAccess = 'allowed' | 'denied' | 'unknown' | 'replaced';
export type AccessAnswer = { access: AuthorAccess } | { access: 'expired'; correlationId: string };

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
export async function loadAuthorAccess(token: string, signal: AbortSignal): Promise<AccessAnswer> {
  let me: SessionAnswer;
  let roles: SessionAnswer;
  try {
    [me, roles] = await Promise.all([
      sessionRequest(token, '/api/v1/me', { signal }),
      sessionRequest(token, '/api/v1/roles', { signal }),
    ]);
  } catch (error) {
    if (signal.aborted) throw error;
    return { access: 'unknown' };
  }
  if (me.outcome === 'replaced' || roles.outcome === 'replaced') return { access: 'replaced' };
  const expired = [me, roles].find((answer) => answer.outcome === 'expired');
  if (expired) return { access: 'expired', correlationId: correlationOf(expired, clientId()) };
  if (me.status === 403 || roles.status === 403) return { access: 'denied' };
  if (me.status !== 200 || roles.status !== 200) return { access: 'unknown' };
  const profile = isRecord(me.body) ? me.body.data : null;
  const data = isRecord(roles.body) ? roles.body.data : null;
  const list = isRecord(data) ? data.roles : null;
  if (!isProfile(profile) || !Array.isArray(list) || !list.every(isRole))
    return { access: 'unknown' };
  return {
    access: resolveRolePermissions(profile, list).includes(AUTHOR_PERMISSION)
      ? 'allowed'
      : 'denied',
  };
}
