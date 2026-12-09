'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { clientRequestId } from '@/features/claim-policies/claim-policies-api';
import { loadAuthorAccess } from '@/features/claim-policies/create-draft-api';
import type { SessionOwner } from '@/features/claim-policies/session-request';
import { loadAccountNames, type AccountName, type NamesAnswer } from './account-names';

/** Why the account names did not load; the screen says so and keeps ids (D18). */
export type NamesFailure = Omit<Extract<NamesAnswer, { kind: 'failed' }>, 'kind'>;
import {
  APPROVE_PERMISSION,
  outcomeOf,
  type ReviewAccess,
  type ReviewOutcome,
} from './review-rules';
import {
  SettlementPolicyApiError,
  fetchSettlementPolicies,
  postReview,
  type ReviewAction,
  type SettlementPolicyPage,
} from './settlement-policies-api';

type Query = { page: number; account: string | null };
type Result = {
  query: Query;
  page: SettlementPolicyPage | null;
  error: SettlementPolicyApiError | null;
};

/**
 * List, permissions and review actions of the settlement policy tab (D15-D16). Each page or reload
 * is a new query object; the previous request is aborted and its answer dropped. Mount with
 * `key={token}`; `owner` is the token AND shop the screen mounted for (FEAT-CLP-01 D22).
 */
export function useSettlementPolicies(
  owner: SessionOwner | null,
  onSessionInvalid: (correlationId: string) => void
) {
  const [query, setQuery] = useState<Query>({ page: 1, account: null });
  const [names, setNames] = useState<AccountName[] | null>(null);
  const [namesFailure, setNamesFailure] = useState<NamesFailure | null>(null);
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
    fetchSettlementPolicies(owner, query.page, abort.signal, query.account).then(
      (page) => {
        if (!abort.signal.aborted) setResult({ query, page, error: null });
      },
      (caught: unknown) => {
        if (abort.signal.aborted) return;
        const error =
          caught instanceof SettlementPolicyApiError
            ? caught
            : new SettlementPolicyApiError('unavailable', clientRequestId());
        setResult({ query, page: null, error });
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

  // Best-effort names (D18): a failure keeps ids, is shown, and never blocks the list or the form.
  useEffect(() => {
    const abort = new AbortController();
    loadAccountNames(owner, abort.signal).then(
      (answer) => {
        if (abort.signal.aborted) return;
        if (answer.kind === 'session') sessionInvalid.current(answer.correlationId);
        setNames(answer.kind === 'names' ? answer.names : null);
        setNamesFailure(
          answer.kind === 'failed'
            ? { forbidden: answer.forbidden, correlationId: answer.correlationId }
            : null
        );
      },
      () => {}
    );
    return () => abort.abort();
  }, [owner]);

  const retry = useCallback(() => setQuery((previous) => ({ ...previous })), []);
  const setPage = useCallback(
    (page: number) => setQuery((previous) => ({ ...previous, page })),
    []
  );
  /** A new filter starts at page 1; an answer for the previous filter is dropped (D19). */
  const setAccount = useCallback((account: string | null) => setQuery({ page: 1, account }), []);

  /** One action at a time: a second call while one is in flight sends nothing (D16). */
  const review = useCallback(
    async (id: string, action: ReviewAction, reason: string | null) => {
      if (busyRef.current) return false;
      busyRef.current = true;
      setBusy(true);
      setOutcome(null);
      const signal = unmounted.current.signal;
      const fallback = clientRequestId();
      try {
        const answer = await postReview(owner, id, action, reason, signal);
        if (signal.aborted) return false;
        const next = outcomeOf(answer, fallback);
        setOutcome(next);
        if (next.kind === 'session') sessionInvalid.current(next.correlationId);
        if (next.reload) retry();
        return next.kind === 'done';
      } catch {
        return false;
      } finally {
        busyRef.current = false;
        if (!signal.aborted) setBusy(false);
      }
    },
    [owner, retry]
  );

  const current = result?.query === query ? result : null;
  return {
    page: query.page,
    setPage,
    account: query.account,
    setAccount,
    names,
    namesFailure,
    retry,
    loading: current === null,
    data: current?.page ?? null,
    error: current?.error ?? null,
    access,
    busy,
    outcome,
    review,
  };
}
