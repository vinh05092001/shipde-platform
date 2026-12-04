import { loadAccess, type AccessCheck } from './access-check';
import {
  type OnStatus,
  WorkboxError,
  clientRequestId,
  fetchWorkbox,
  type WorkboxFilters,
  type WorkboxPage,
} from './exceptions-api';
import { replacesLookup, type Lookup } from './session-end';

/** The 403 lock and the lookup code it shows. */
export interface Locked {
  error: WorkboxError;
  lookup: Lookup;
}

/** Where a 401 or 403 goes: the lock (403) and the session-end record (401). */
export interface DenialHandlers {
  lock: (locked: Locked) => void;
  endSession: (lookup: Lookup) => void;
}

/**
 * The first 403 owns the lock; its lookup code changes only as `replacesLookup` allows (D10: same
 * request, body over header over client fallback), so the body's id replaces the status line's.
 */
export function nextLock(held: Locked | null, next: Locked): Locked {
  return held && !replacesLookup(held.lookup, next.lookup) ? held : next;
}

/**
 * The lookup code a status line shows (D10): the `x-correlation-id` header if present, else the
 * request's own client fallback, allocated when the request started. Never empty, so a 401 or 403
 * shown before its body (or with a body that never arrives) always has a code (review round 10).
 */
export function statusLineLookup(request: string, fallback: string, header: string | null): Lookup {
  return header !== null
    ? { request, correlationId: header, source: 'header' }
    : { request, correlationId: fallback, source: 'client' };
}

/**
 * The status-line handler for one HTTP request, applied whether it is current or stale (D9, D10):
 * a 403 locks and a 401 ends the session at once, with that request's `statusLineLookup`; its body
 * (a higher source) replaces the code later through `replacesLookup`.
 */
export function onStatusLine(
  request: string,
  fallback: string,
  handlers: DenialHandlers
): OnStatus {
  return (status, header) => {
    if (status !== 401 && status !== 403) return;
    const lookup = statusLineLookup(request, fallback, header);
    if (status === 401) return handlers.endSession(lookup);
    const error = new WorkboxError('forbidden', lookup.correlationId ?? fallback, lookup.source);
    handlers.lock({ error, lookup });
  };
}

/** A 401 or 403 decided once its body is read: the same request id, the body-resolved code. */
export function onDenialBody(
  status: 401 | 403,
  request: string,
  error: WorkboxError,
  handlers: DenialHandlers
) {
  const lookup: Lookup = {
    request,
    correlationId: error.correlationId || null,
    source: error.source,
  };
  if (status === 403) handlers.lock({ error, lookup });
  else handlers.endSession(lookup);
}

/** The access check (/me, /roles) with every 401 and 403 routed to `handlers`. */
export function checkAccess(
  token: string,
  stale: AbortSignal,
  handlers: DenialHandlers
): Promise<AccessCheck> {
  return loadAccess(
    token,
    stale,
    (request, fallback) => onStatusLine(request, fallback, handlers),
    (status, request, error) => onDenialBody(status, request, error, handlers)
  );
}

/** A list answer for the screen, or null when a 401 or 403 took it over. */
export type ListOutcome = { page: WorkboxPage | null; error: WorkboxError | null } | null;

/**
 * One list request (GET /api/v1/exceptions) with its own request id and client fallback; its 401
 * and 403 go to `handlers` at the status line and again with the body's code. Every error it
 * returns carries that request's code: body, then header, then the same fallback.
 */
export function sendList(
  token: string,
  filters: WorkboxFilters,
  page: number,
  stale: AbortSignal,
  handlers: DenialHandlers
): Promise<ListOutcome> {
  // Both allocated when the request starts: the status line may need the fallback (round 10).
  const [request, fallback] = [clientRequestId(), clientRequestId()];
  const onStatus = onStatusLine(request, fallback, handlers);
  return fetchWorkbox(token, filters, page, stale, onStatus, fallback).then(
    (answer) => ({ page: answer, error: null }),
    (caught: unknown) => {
      if (caught instanceof WorkboxError && caught.kind === 'forbidden') {
        onDenialBody(403, request, caught, handlers);
        return null;
      }
      if (caught instanceof WorkboxError && caught.kind === 'session') {
        onDenialBody(401, request, caught, handlers);
        return null;
      }
      const error =
        caught instanceof WorkboxError ? caught : new WorkboxError('unavailable', fallback);
      return { page: null, error };
    }
  );
}
