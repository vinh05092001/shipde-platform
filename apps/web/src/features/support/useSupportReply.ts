'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { SupportRequestError } from './support-api';
import { type SupportReplyCommand, replyOutcome } from './support-reply';
import { postReply } from './support-thread-api';

interface ReplyState {
  token: string | null;
  /** Held while the reply may exist or a retry is offered; the box is locked to this text. */
  command: SupportReplyCommand | null;
  sending: boolean;
  uncertain: boolean;
  error: SupportRequestError | null;
  locked: SupportRequestError | null;
  resolved: boolean;
  /** Counts accepted replies, for the "sent" announcement. */
  sent: number;
}

const fresh = (token: string | null): ReplyState => ({
  token,
  command: null,
  sending: false,
  uncertain: false,
  error: null,
  locked: null,
  resolved: false,
  sent: 0,
});

/** One ticket's reply sends, bound to the current session like the create hook. */
export function useSupportReply(
  token: string | null,
  ticketId: string,
  onSignedOut: () => void,
  onChanged: () => void
) {
  const [stored, setStored] = useState(() => fresh(token));
  const state = stored.token === token ? stored : fresh(token);
  const session = useRef(token);
  const inFlight = useRef<AbortController | null>(null);

  useEffect(() => {
    session.current = token;
    return () => {
      inFlight.current?.abort();
      inFlight.current = null;
    };
  }, [token]);

  const update = useCallback((owner: string, change: (s: ReplyState) => ReplyState) => {
    setStored((prev) => {
      if (owner !== session.current) return prev;
      return change(prev.token === owner ? prev : fresh(owner));
    });
  }, []);

  const send = async (command: SupportReplyCommand) => {
    const owner = token;
    if (!owner || inFlight.current || state.locked || state.resolved) return;
    if (state.command && state.command !== command) return;
    const wasUncertain = state.uncertain;
    const controller = new AbortController();
    inFlight.current = controller;
    update(owner, (s) => ({ ...s, command, sending: true, error: null }));
    try {
      await postReply(owner, ticketId, command, controller.signal);
      if (controller.signal.aborted) return;
      update(owner, (s) => ({ ...fresh(owner), sent: s.sent + 1 }));
      onChanged();
    } catch (caught) {
      if (controller.signal.aborted) return;
      const error =
        caught instanceof SupportRequestError
          ? caught
          : new SupportRequestError('unavailable', command.requestId);
      if (error.kind === 'unauthenticated') {
        update(owner, () => fresh(owner));
        onSignedOut();
        return;
      }
      const outcome = replyOutcome(error, wasUncertain);
      update(owner, (s) => ({
        ...s,
        command: outcome.keep ? command : null,
        sending: false,
        uncertain: outcome.uncertain,
        error,
        locked: outcome.locked ? error : s.locked,
        resolved: outcome.resolved,
      }));
      if (outcome.resolved) onChanged();
    } finally {
      if (inFlight.current === controller) inFlight.current = null;
    }
  };

  return {
    ...state,
    send: (command: SupportReplyCommand) => void send(command),
    retry: () => {
      if (state.command) void send(state.command);
    },
  };
}
