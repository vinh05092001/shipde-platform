'use client';

import type { PickupRequest } from '@shipde/contracts';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Answer } from '../pickup-handover/handover-api';
import { CreateError, type CreateInput, createRequest, keepsKey } from './pickup-create-api';
import {
  dropHeldCreate,
  type HeldCreate,
  holdCreate,
  keyFor,
  readHeldCreate,
} from './pickup-create-key';
import { callFor } from './usePickupList';

export type CreateState =
  | { phase: 'idle' }
  | { phase: 'sending' }
  | { phase: 'created'; answer: Answer<PickupRequest> }
  | { phase: 'failed'; error: CreateError; sent: CreateInput };

/**
 * D17: one create at a time. The ref blocks a second send before React re-renders (double click);
 * the same shipments, date and shift reuse the held key, anything else takes a new one.
 * `held` is the submission found in sessionStorage on mount, if its answer never arrived.
 */
export function useCreatePickup(token: string, onSignedOut: () => void) {
  const [held] = useState<HeldCreate | null>(readHeldCreate);
  const [state, setState] = useState<CreateState>({ phase: 'idle' });
  const heldRef = useRef<HeldCreate | null>(held);
  const inFlight = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      inFlight.current?.abort();
      inFlight.current = null;
    },
    []
  );

  const send = useCallback(
    (input: CreateInput) => {
      if (inFlight.current) return;
      const key = keyFor(heldRef.current, input);
      const next = { key, ...input };
      heldRef.current = next;
      holdCreate(next);
      const controller = new AbortController();
      inFlight.current = controller;
      setState({ phase: 'sending' });
      createRequest(callFor(token, onSignedOut, controller.signal), key, input).then(
        (answer) => {
          if (controller.signal.aborted) return;
          inFlight.current = null;
          heldRef.current = null;
          dropHeldCreate();
          setState({ phase: 'created', answer });
        },
        (caught: unknown) => {
          if (controller.signal.aborted) return;
          inFlight.current = null;
          const error =
            caught instanceof CreateError ? caught : new CreateError('unavailable', null);
          if (!keepsKey(error.kind)) {
            heldRef.current = null;
            dropHeldCreate();
          }
          setState({ phase: 'failed', error, sent: input });
        }
      );
    },
    [token, onSignedOut]
  );
  return { held, state, send };
}
