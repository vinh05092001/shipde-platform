export type BulkStatusAction = 'activate' | 'deactivate' | 'assign_scopes';
export type ScopeField = 'store_scopes' | 'warehouse_scopes';
export type ScopeChanges = Partial<Record<ScopeField, readonly string[]>>;
export type ScopeGrants = Record<ScopeField, readonly string[]>;

/** A user the admin selected, as shown in the dialog and the result list. */
export interface BulkTarget {
  readonly id: string;
  readonly name: string;
}

/**
 * One bulk status request. Body, Idempotency-Key and request id are fixed at submit, so a retry
 * after a lost answer replays the stored batch instead of running it again (BR-COM03 replay).
 */
export interface UserBulkRequest {
  readonly body: string;
  readonly ids: readonly string[];
  readonly idempotencyKey: string;
  readonly requestId: string;
}

export interface BulkStatusCommand extends UserBulkRequest {
  readonly action: BulkStatusAction;
  readonly targets: readonly BulkTarget[];
  /** Lower-case, de-duplicated, in list order: exactly what the API echoes back. */
  readonly ids: readonly string[];
  /** The normalised suspension reason; null for activation. */
  readonly reason: string | null;
  readonly scopeChanges?: ScopeChanges;
}

/** The API's default BULK_ACTION_MAX_ITEMS; a larger selection is refused before sending. */
export const BULK_MAX_ITEMS = 100;
/** bulk.dto.ts checks `reason.length > 500`: UTF-16 code units of the reason as sent. */
export const REASON_MAX_LENGTH = 500;
export const MAX_SCOPES_PER_FIELD = 50;

export function createUserExportCommand(ids: string[]): UserBulkRequest | null {
  const canonical = [...new Set(ids.map((id) => id.toLowerCase()))];
  if (canonical.length === 0 || canonical.length > BULK_MAX_ITEMS) return null;
  return Object.freeze({
    ids: Object.freeze(canonical),
    body: JSON.stringify({ entity_type: 'users', action: 'export_csv', ids: canonical }),
    idempotencyKey: randomHex(),
    requestId: `web-${randomHex()}`,
  });
}

export type ReasonProblem = 'empty' | 'too_long';
export function reasonProblem(raw: string): ReasonProblem | null {
  const reason = raw.normalize('NFC').trim();
  if (!reason) return 'empty';
  return reason.length > REASON_MAX_LENGTH ? 'too_long' : null;
}

/** `randomUUID` only exists on HTTPS and localhost; `getRandomValues` works on every origin. */
function randomHex(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** Returns null when nothing is sendable: no target, too many, or a missing suspension reason. */
export function createBulkStatusCommand(
  action: BulkStatusAction,
  targets: readonly BulkTarget[],
  rawReason: string,
  scopeChanges: ScopeChanges = {}
): BulkStatusCommand | null {
  const ids = [...new Set(targets.map((target) => target.id.toLowerCase()))];
  if (ids.length === 0 || ids.length > BULK_MAX_ITEMS) return null;
  if (action === 'deactivate' && reasonProblem(rawReason)) return null;
  const reason = action === 'deactivate' ? rawReason.normalize('NFC').trim() : null;
  const scopes = Object.fromEntries(
    Object.entries(scopeChanges)
      .filter(([, values]) => values.length > 0)
      .map(([field, values]) => [field, Object.freeze([...new Set(values)])])
  ) as ScopeChanges;
  if (action === 'assign_scopes') {
    const groups = Object.values(scopes);
    if (groups.length === 0 || groups.some((values) => values.length > MAX_SCOPES_PER_FIELD)) {
      return null;
    }
  }
  const payload =
    action === 'assign_scopes'
      ? { params: scopes }
      : reason === null
        ? {}
        : { confirm: true, params: { reason } };
  return Object.freeze({
    action,
    targets: Object.freeze(targets.map((target) => Object.freeze({ ...target }))),
    ids: Object.freeze(ids),
    reason,
    scopeChanges: action === 'assign_scopes' ? Object.freeze(scopes) : undefined,
    body: JSON.stringify({ entity_type: 'users', action, ids, ...payload }),
    idempotencyKey: randomHex(),
    requestId: `web-${randomHex()}`,
  });
}
