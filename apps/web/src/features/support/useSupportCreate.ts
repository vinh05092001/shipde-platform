'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  draftCreating,
  draftNotCreated,
  draftSubmitted,
  isStoredSession,
  isStoredToken,
  type DraftOwner,
} from './draft-store';
import { postSupportRequest, SupportRequestError } from './support-api';
import type { SupportCreateCommand } from './support-command';

export interface CreateState {
  /** Held while the ticket may exist; the text is locked and a retry resends exactly this. */
  command: SupportCreateCommand | null;
  sending: boolean;
  uncertain: boolean;
  error: SupportRequestError | null;
  /** A 403 locks the form for this session. */
  locked: SupportRequestError | null;
  /** The ticket and the session that created it; shown only while that session is the stored one. */
  created: { id: string; correlationId: string; by: DraftOwner } | null;
}

/** Everything belongs to one signed-in session and is dropped when the token changes. */
interface Stored extends CreateState {
  token: string | null;
}

const fresh = (token: string | null): Stored => ({
  token,
  command: null,
  sending: false,
  uncertain: false,
  error: null,
  locked: null,
  created: null,
});

/**
 * The create under D8's session rule, as for every draft request: it discards the form's draft, so
 * it is sent only while `owner` is still the stored session, and its answer is applied only while
 * `owner` still is (round 9): null means nothing this tab may show (not sent, or another tab signed
 * in meanwhile; the server already holds the right state). Its 401 signs out only while the token
 * that got it is still the stored one. A thrown error always belongs to the stored session.
 * A 2xx clears the local draft text here, in the same synchronous step as the session check
 * (round 10): no React render runs between the check and the effect.
 */
export async function sendCreate(
  owner: DraftOwner,
  command: SupportCreateCommand,
  signal: AbortSignal,
  onSignedOut: () => void
): Promise<{ id: string; correlationId: string } | null> {
  if (!isStoredSession(owner)) return null;
  // The tombstone this create writes names createId; only that proves it committed (D8).
  if (command.draft) draftCreating(owner, command.draft.createId);
  let created: { id: string; correlationId: string };
  try {
    created = await postSupportRequest(owner.token, command, signal);
  } catch (caught) {
    const expired = caught instanceof SupportRequestError && caught.kind === 'unauthenticated';
    if (expired && !signal.aborted && isStoredToken(owner.token)) onSignedOut();
    if (!signal.aborted && !isStoredSession(owner)) return null;
    throw caught;
  }
  if (!isStoredSession(owner)) return null;
  // The request exists and the API discarded this form's draft in the same transaction
  // (AC-COM-08-10, D8): only the local text is cleared, and the next form gets a new writer id.
  draftSubmitted(owner);
  return created;
}

/** `owner` is the signed-in session (token, shop, user) the create and its draft belong to. */
export function useSupportCreate(
  token: string | null,
  owner: DraftOwner | null,
  onSignedOut: () => void
) {
  const [stored, setStored] = useState<Stored>(() => fresh(token));
  const state = stored.token === token ? stored : fresh(token);
  const session = useRef(token);
  const inFlight = useRef<AbortController | null>(null);

  useEffect(() => {
    session.current = token;
    // A new or ended session aborts the old session's request; its answer is never applied.
    return () => {
      inFlight.current?.abort();
      inFlight.current = null;
    };
  }, [token]);

  const update = useCallback((owner: string, change: (s: Stored) => Stored) => {
    setStored((prev) => {
      if (owner !== session.current) return prev;
      return change(prev.token === owner ? prev : fresh(owner));
    });
  }, []);

  const send = async (command: SupportCreateCommand) => {
    const by = owner;
    // The ref, not the rendered state, rejects a second submit (Enter) before React re-renders.
    if (!by || by.token !== token || inFlight.current || state.locked || state.created) return;
    if (state.command && state.command !== command) return;
    const wasUncertain = state.uncertain;
    const controller = new AbortController();
    inFlight.current = controller;
    const mine = by.token;
    update(mine, (s) => ({ ...s, command, sending: true, error: null }));
    try {
      const created = await sendCreate(by, command, controller.signal, onSignedOut);
      if (controller.signal.aborted) return;
      if (!created) {
        // Another tab holds the stored session (before the send, or when the answer came): this
        // tab shows nothing of it, sets no ticket, clears no draft and does not navigate.
        update(mine, (s) => ({ ...s, command: s.uncertain ? command : null, sending: false }));
        return;
      }
      // Applied only while `by` is still the stored session when React commits it (round 10):
      // another tab may sign in between the answer and the render.
      update(mine, (s) =>
        isStoredSession(by)
          ? { ...s, command: null, sending: false, uncertain: false, created: { ...created, by } }
          : { ...s, command: null, sending: false, uncertain: false }
      );
    } catch (caught) {
      if (controller.signal.aborted) return;
      let error =
        caught instanceof SupportRequestError
          ? caught
          : new SupportRequestError('unavailable', command.requestId);
      if (error.kind === 'unauthenticated') {
        // sendCreate signed out if this token is still stored; the screen then shows that state.
        if (!wasUncertain) draftNotCreated(by);
        update(mine, () => fresh(mine));
        return;
      }
      // Only a 400 or 409 proves nothing was created. Any other answer (a 5xx, a 404 from a proxy)
      // proves nothing, and a later 403 does not settle an earlier uncertain send.
      const forbidden = error.kind === 'forbidden';
      const settled = error.kind === 'rejected' || error.kind === 'conflict';
      const uncertain = forbidden ? wasUncertain : !settled;
      if (uncertain && !forbidden)
        error = new SupportRequestError('unavailable', error.correlationId);
      if (!uncertain) draftNotCreated(by);
      update(mine, (s) => ({
        ...s,
        command: uncertain ? command : null,
        sending: false,
        uncertain,
        error,
        locked: forbidden ? error : s.locked,
      }));
    } finally {
      if (inFlight.current === controller) inFlight.current = null;
    }
  };

  return {
    ...(state as CreateState),
    submit: (command: SupportCreateCommand) => void send(command),
    retry: () => {
      if (state.command) void send(state.command);
    },
  };
}
