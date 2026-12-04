'use client';

import type { PickupRequest } from '@shipde/contracts';
import { useCallback, useEffect, useRef, useState } from 'react';
import { cancelRequest, type PickupListError } from './pickup-list-api';
import { asListError, callFor } from './usePickupList';

export type CancelState =
  | { id: string; phase: 'confirm' }
  | { id: string; phase: 'sending' }
  | { id: string; phase: 'failed'; error: PickupListError };

/**
 * D14: one cancel at a time. The ref blocks a second send before React re-renders (double click);
 * a lost answer is asked again for the same id, which D10 makes safe by state.
 */
export function useCancelPickup(
  token: string,
  onSignedOut: () => void,
  onCancelled: (item: PickupRequest) => void
) {
  const [state, setState] = useState<CancelState | null>(null);
  const inFlight = useRef<AbortController | null>(null);
  useEffect(() => () => inFlight.current?.abort(), []);

  const send = useCallback(
    (id: string) => {
      if (inFlight.current) return;
      const controller = new AbortController();
      inFlight.current = controller;
      setState({ id, phase: 'sending' });
      cancelRequest(callFor(token, onSignedOut, controller.signal), id).then(
        (answer) => {
          if (controller.signal.aborted) return;
          inFlight.current = null;
          setState(null);
          onCancelled(answer.data);
        },
        (caught: unknown) => {
          if (controller.signal.aborted) return;
          inFlight.current = null;
          setState({ id, phase: 'failed', error: asListError(caught) });
        }
      );
    },
    [token, onSignedOut, onCancelled]
  );

  const ask = useCallback((id: string) => {
    if (!inFlight.current) setState({ id, phase: 'confirm' });
  }, []);
  const dismiss = useCallback(() => {
    if (!inFlight.current) setState(null);
  }, []);
  return { state, ask, send, dismiss };
}
