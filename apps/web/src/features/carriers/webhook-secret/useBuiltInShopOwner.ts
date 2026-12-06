'use client';

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { isStoredOwner, ownerEpoch } from '@/features/claim-policies/session-request';
import { checkBuiltInShopOwner } from './api';

export type OwnerAccessStatus =
  | 'loading'
  | 'owner'
  | 'not_owner'
  | 'expired'
  | 'forbidden'
  | 'unverified';

export interface OwnerAccessState {
  status: OwnerAccessStatus;
  correlationId: string | null;
}

function subscribeSession(notify: () => void) {
  window.addEventListener('storage', notify);
  return () => window.removeEventListener('storage', notify);
}

/**
 * FEAT-TRK-01 Slice B: verifies live built-in shop OWNER authority via GET /api/v1/me whenever the
 * carrier accounts list has rows. Aborts on session/shop change or unmount and drops stale answers.
 */
export function useBuiltInShopOwner(
  token: string | null,
  shopId: string | null,
  enabled: boolean
): OwnerAccessState & { retry: () => void } {
  const epoch = useSyncExternalStore(subscribeSession, ownerEpoch, () => 0);
  const [state, setState] = useState<OwnerAccessState & { epoch: number }>({
    status: 'loading',
    correlationId: null,
    epoch,
  });
  const [attempt, setAttempt] = useState(0);
  const live = useRef({ generation: 0, token, shopId });

  useEffect(() => {
    const ref = live.current;
    ref.token = token;
    ref.shopId = shopId;
    const generation = ++ref.generation;

    if (!enabled || !token || !shopId || !isStoredOwner({ token, merchantId: shopId })) {
      return;
    }

    const abort = new AbortController();
    Promise.resolve().then(async () => {
      if (generation !== ref.generation || abort.signal.aborted) return;
      setState((prev) =>
        prev.status === 'loading' ? prev : { status: 'loading', correlationId: null, epoch }
      );
      const outcome = await checkBuiltInShopOwner(token, shopId, abort.signal);
      if (
        !outcome ||
        generation !== ref.generation ||
        ref.token !== token ||
        ref.shopId !== shopId
      ) {
        return;
      }
      setState({
        epoch,
        status: outcome.kind === 'unavailable' ? 'unverified' : outcome.kind,
        correlationId: outcome.correlationId,
      });
    });

    return () => {
      ref.generation += 1;
      abort.abort();
    };
  }, [token, shopId, enabled, attempt, epoch]);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  if (!token || !shopId || !isStoredOwner({ token, merchantId: shopId }))
    return { status: 'unverified', correlationId: null, retry };
  return { ...state, status: state.epoch === epoch ? state.status : 'loading', retry };
}
