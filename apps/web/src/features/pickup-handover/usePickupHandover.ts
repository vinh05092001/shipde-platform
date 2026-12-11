'use client';

import { readBrowserSession } from '@/lib/session-transport';
import type { PickupHandover, PickupRequest } from '@shipde/contracts';
import { useCallback, useEffect, useRef, useState } from 'react';
import { type Answer, getHandover, getRequest, HandoverError } from './handover-api';

export type HandoverView =
  | { phase: 'loading' }
  | { phase: 'failed'; error: HandoverError }
  | { phase: 'open'; request: Answer<PickupRequest> }
  | { phase: 'recorded'; request: Answer<PickupRequest>; handover: Answer<PickupHandover> };

export const isCurrentToken = (token: string) => {
  try {
    return readBrowserSession(window.localStorage) === token;
  } catch {
    return false;
  }
};

const asError = (caught: unknown) =>
  caught instanceof HandoverError ? caught : new HandoverError('unavailable', null);

/**
 * D9: reads the pickup request, then its handover. A 404 on the handover of a readable request
 * means none is recorded yet, so the checklist opens; every other failure is the screen's state.
 */
export function usePickupHandover(requestId: string, token: string, onSignedOut: () => void) {
  const [view, setView] = useState<HandoverView>({ phase: 'loading' });
  const inFlight = useRef<AbortController | null>(null);

  const start = useCallback(() => {
    inFlight.current?.abort();
    const controller = new AbortController();
    inFlight.current = controller;
    const c = {
      token,
      requestId,
      signal: controller.signal,
      onExpired: () => {
        if (isCurrentToken(token)) onSignedOut();
      },
    };
    const settle = (next: HandoverView) => {
      if (!controller.signal.aborted) setView(next);
    };
    getRequest(c).then(
      (request) =>
        getHandover(c).then(
          (handover) => settle({ phase: 'recorded', request, handover }),
          (caught: unknown) => {
            const error = asError(caught);
            settle(
              error.kind === 'not_found' ? { phase: 'open', request } : { phase: 'failed', error }
            );
          }
        ),
      (caught: unknown) => settle({ phase: 'failed', error: asError(caught) })
    );
  }, [requestId, token, onSignedOut]);

  useEffect(() => {
    start();
    return () => inFlight.current?.abort();
  }, [start]);

  const reload = useCallback(() => {
    setView({ phase: 'loading' });
    start();
  }, [start]);

  const recorded = useCallback(
    (request: Answer<PickupRequest>, handover: Answer<PickupHandover>) =>
      setView({ phase: 'recorded', request, handover }),
    []
  );
  return { view, reload, recorded };
}
