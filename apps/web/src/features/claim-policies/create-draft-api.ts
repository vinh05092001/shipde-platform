import type { ClaimPolicy } from '@shipde/contracts';
import {
  resolveRolePermissions,
  type RoleConfiguration,
  type ShellProfile,
} from '@/components/shell/navigation';
import { decodeCreated, isDraftField, type DraftCommand, type DraftField } from './draft-command';
import { clientRequestId as clientId } from './claim-policies-api';
import {
  ownerEpoch,
  sessionRequest,
  stillOwns,
  type SessionAnswer,
  type SessionOwner,
} from './session-request';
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
  owner: SessionOwner,
  command: DraftCommand,
  signal: AbortSignal,
  /** Gets the status and the header correlation id, if any, before the body is read. */
  onStatus: (status: number, headerCorrelation: string | null) => void
): Promise<{ policy: ClaimPolicy; correlationId: string }> {
  // Taken before sending: a failure after any owner change since (even A→B→A) is `replaced`.
  const since = ownerEpoch();
  let answer: SessionAnswer;
  try {
    answer = await sessionRequest(owner, '/api/v1/policies/claims', {
      method: 'POST',
      body: command.json,
      signal,
      onStatus,
    });
  } catch (error) {
    if (signal.aborted) throw error;
    // The POST may have gone out: after an owner change it is a replaced session, never a plain
    // `unavailable` whose retry the store (which dropped the command) could not send (round 9).
    if (!stillOwns(owner, since))
      throw new CreateDraftError('replaced', command.requestId, [], true);
    throw new CreateDraftError('unavailable', command.requestId);
  }
  const correlationId = correlationOf(answer, command.requestId);
  if (answer.outcome === 'replaced')
    throw new CreateDraftError(
      'replaced',
      correlationId,
      [],
      answer.status !== null || answer.sent === true
    );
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

function accessOf(me: SessionAnswer, roles: SessionAnswer, permission: string): AccessAnswer {
  if (me.status !== 200 || roles.status !== 200) return { access: 'unknown' };
  const profile = isRecord(me.body) ? me.body.data : null;
  const data = isRecord(roles.body) ? roles.body.data : null;
  const list = isRecord(data) ? data.roles : null;
  if (!isProfile(profile) || !Array.isArray(list) || !list.every(isRole))
    return { access: 'unknown' };
  return {
    access: resolveRolePermissions(profile, list).includes(permission) ? 'allowed' : 'denied',
  };
}

/**
 * Whether the create action is offered, resolved the way the app shell does: GET /me and
 * /roles, then the role's permission codes. The API still decides; this only hides the action.
 *
 * Each request is judged on its own as it answers, so one that fails or stalls never hides the
 * other's outcome. The first decisive outcome wins, by precedence: a 401 for the stored token
 * (signs out at once, D22) > `replaced` > a 403 (at its status line) > anything else. Only a 401
 * status line for the still-stored token waits for its body (the correlation id), and a 403 waits
 * for it. `replaced` never waits: once the token is no longer stored, a pending 401 can only end
 * as `replaced` too (sessionRequest's table), so it is decided at once. Only when both requests
 * have settled with nothing decisive is the answer `unknown` or the resolved role.
 * `permission` is the code checked; the settlement policy tab (FEAT-SET-01 D16) passes its own.
 */
export function loadAuthorAccess(
  owner: SessionOwner | null,
  signal: AbortSignal,
  permission: string = AUTHOR_PERMISSION
): Promise<AccessAnswer> {
  if (signal.aborted) return Promise.reject(new DOMException('Aborted', 'AbortError'));
  // Aborted once the answer is decided, so the request that lost does not linger.
  const inner = new AbortController();
  // Any owner change after this, even a switch away and back, decides `replaced` (round 8).
  const since = ownerEpoch();
  return new Promise<AccessAnswer>((resolve, reject) => {
    let done = false;
    let pending401 = 0;
    let replaced = false;
    let forbidden = false;
    const onAbort = () => {
      if (done) return;
      done = true;
      inner.abort();
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    const finish = (answer: AccessAnswer) => {
      if (done) return;
      done = true;
      signal.removeEventListener('abort', onAbort);
      inner.abort();
      resolve(answer);
    };
    const decide = () => {
      if (replaced || !stillOwns(owner, since)) finish({ access: 'replaced' });
      else if (pending401 === 0 && forbidden) finish({ access: 'denied' });
    };
    const request = (path: string) => {
      let saw401 = false;
      const onStatus = (status: number) => {
        if (status === 401) {
          saw401 = true;
          pending401 += 1;
        } else if (status === 403) forbidden = true;
        decide();
      };
      const settle401 = () => {
        if (!saw401) return;
        saw401 = false;
        pending401 -= 1;
      };
      return sessionRequest(owner, path, { signal: inner.signal, onStatus }).then(
        (answer) => {
          settle401();
          if (answer.outcome === 'expired')
            finish({ access: 'expired', correlationId: correlationOf(answer, clientId()) });
          if (answer.outcome === 'replaced') replaced = true;
          if (answer.status === 403) forbidden = true;
          decide();
          return answer;
        },
        (error: unknown) => {
          settle401();
          decide();
          throw error;
        }
      );
    };
    void Promise.allSettled([request('/api/v1/me'), request('/api/v1/roles')]).then(
      ([me, roles]) => {
        if (me.status === 'fulfilled' && roles.status === 'fulfilled')
          finish(accessOf(me.value, roles.value, permission));
        else finish({ access: 'unknown' });
      }
    );
  });
}
