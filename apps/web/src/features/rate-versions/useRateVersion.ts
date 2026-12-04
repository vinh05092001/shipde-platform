'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { clientRequestId } from '@/features/claim-policies/claim-policies-api';
import { loadAuthorAccess } from '@/features/claim-policies/create-draft-api';
import type { SessionOwner } from '@/features/claim-policies/session-request';
import { APPROVE_PERMISSION, type ReviewAccess } from '@/features/settlement-policies/review-rules';
import {
  RateVersionApiError,
  fetchRateVersion,
  postVersionReview,
  type LoadedVersion,
  type ReviewAction,
} from './rate-versions-api';
import { outcomeOf, type ReviewOutcome } from './review-outcome';

type Query = { id: string };
type Result = { query: Query; loaded: LoadedVersion | null; error: RateVersionApiError | null };

/**
 * One rate version, the caller's permissions and its review actions (D10-D11). Each read is a new
 * query object; the previous request is aborted and its answer dropped. Mount with `key={token}`;
 * `owner` is the token AND shop the screen mounted for (FEAT-CLP-01 D22).
 */
export function useRateVersion(
  owner: SessionOwner | null,
  id: string,
  onSessionInvalid: (correlationId: string) => void
) {
  const [query, setQuery] = useState<Query>({ id });
  const [result, setResult] = useState<Result | null>(null);
  const [access, setAccess] = useState<ReviewAccess>({ author: false, approve: false });
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<ReviewOutcome | null>(null);
  const sessionInvalid = useRef(onSessionInvalid);
  useEffect(() => {
    sessionInvalid.current = onSessionInvalid;
  }, [onSessionInvalid]);
  const busyRef = useRef(false);
  const unmounted = useRef(new AbortController());
  useEffect(() => {
    const live = new AbortController();
    unmounted.current = live;
    return () => live.abort();
  }, []);

  useEffect(() => {
    const abort = new AbortController();
    fetchRateVersion(owner, query.id, abort.signal).then(
      (loaded) => {
        if (!abort.signal.aborted) setResult({ query, loaded, error: null });
      },
      (caught: unknown) => {
        if (abort.signal.aborted) return;
        const error =
          caught instanceof RateVersionApiError
            ? caught
            : new RateVersionApiError('unavailable', clientRequestId());
        setResult({ query, loaded: null, error });
        if (error.kind === 'session') sessionInvalid.current(error.correlationId);
      }
    );
    return () => abort.abort();
  }, [owner, query]);

  // Only offers actions; a denied, unknown or failed check offers none and the API still decides.
  useEffect(() => {
    const abort = new AbortController();
    const check = (permission?: string) =>
      loadAuthorAccess(owner, abort.signal, permission).then((answer) => {
        if (answer.access === 'expired' && !abort.signal.aborted)
          sessionInvalid.current(answer.correlationId);
        return answer.access === 'allowed';
      });
    Promise.all([check(), check(APPROVE_PERMISSION)]).then(
      ([author, approve]) => {
        if (!abort.signal.aborted) setAccess({ author, approve });
      },
      () => {}
    );
    return () => abort.abort();
  }, [owner]);

  const retry = useCallback(() => setQuery((previous) => ({ ...previous })), []);

  /** One action at a time: a second call while one is in flight sends nothing (D11). */
  const review = useCallback(
    async (action: ReviewAction, reason: string | null) => {
      if (busyRef.current) return false;
      busyRef.current = true;
      setBusy(true);
      setOutcome(null);
      const signal = unmounted.current.signal;
      const fallback = clientRequestId();
      try {
        const answer = await postVersionReview(owner, query.id, action, reason, signal);
        if (signal.aborted) return false;
        const next = outcomeOf(answer, fallback);
        setOutcome(next);
        if (next.kind === 'session') sessionInvalid.current(next.correlationId);
        if (next.version) {
          const loaded = { version: next.version, correlationId: next.correlationId };
          setResult({ query, loaded, error: null });
        }
        if (next.reload) retry();
        return next.kind === 'done';
      } catch {
        return false;
      } finally {
        busyRef.current = false;
        if (!signal.aborted) setBusy(false);
      }
    },
    [owner, query, retry]
  );

  const current = result?.query === query ? result : null;
  return {
    retry,
    loading: current === null,
    version: current?.loaded?.version ?? null,
    error: current?.error ?? null,
    access,
    busy,
    outcome,
    review,
  };
}
