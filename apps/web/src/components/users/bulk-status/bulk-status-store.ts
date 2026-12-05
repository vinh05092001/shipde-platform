import type { BulkStatusError, BulkStatusResult } from './bulk-status-api';
import type {
  BulkStatusAction,
  BulkStatusCommand,
  BulkTarget,
  ScopeChanges,
  ScopeGrants,
  UserBulkRequest,
} from './bulk-status-command';

/** Everything here belongs to one signed-in session and is dropped when the token changes. */
export interface SessionState {
  token: string | null;
  allowed: boolean;
  scopeGrants: ScopeGrants;
  lastScopeChanges?: ScopeChanges;
  selected: string[];
  draft: { action: BulkStatusAction; targets: BulkTarget[] } | null;
  /** Kept while the batch may have been committed; a retry resends exactly this. */
  command: BulkStatusCommand | null;
  sending: boolean;
  csvCommand: UserBulkRequest | null;
  csvError: BulkStatusError | null;
  csvOutcome: { exported: number; skipped: number } | null;
  error: BulkStatusError | null;
  result: BulkStatusResult | null;
  /** A 403 locks bulk actions for the rest of the session, even when it arrives late. */
  locked: BulkStatusError | null;
}

export const fresh = (token: string | null): SessionState => ({
  token,
  allowed: false,
  scopeGrants: { store_scopes: [], warehouse_scopes: [] },
  selected: [],
  draft: null,
  command: null,
  sending: false,
  csvCommand: null,
  csvError: null,
  csvOutcome: null,
  error: null,
  result: null,
  locked: null,
});

/**
 * In memory only, never browser storage. It outlives the users list, so leaving the Team section
 * and coming back keeps the session's 403 lock and the frozen command with its Idempotency-Key
 * (D-B1-2, D-B1-5). Another token (sign-out, new sign-in) replaces it.
 */
let shared: SessionState = fresh(null);
const listeners = new Set<() => void>();

export const readBulkSession = () => shared;
export function subscribeBulkSession(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
function publish(next: SessionState) {
  if (next === shared) return;
  shared = next;
  listeners.forEach((listener) => listener());
}

/** Changes the session only while `owner` is still its token; late answers of old ones are dropped. */
export function writeBulkSession(owner: string, change: (s: SessionState) => SessionState) {
  if (shared.token === owner) publish(change(shared));
}

/** A mounted list adopts its token; any other token's state is dropped. */
export function adoptBulkSession(token: string | null) {
  if (shared.token !== token) publish(fresh(token));
}

/** The list unmounted: only the lock and an unsettled command survive, the rest starts over. */
export function parkBulkSession(token: string | null) {
  if (shared.token !== token) return;
  publish({ ...fresh(token), locked: shared.locked, command: shared.command });
}
