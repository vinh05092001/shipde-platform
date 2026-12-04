'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { clientRequestId } from '@/features/claim-policies/claim-policies-api';
import type { SessionOwner } from '@/features/claim-policies/session-request';
import {
  RateSimulationApiError,
  fetchRateSimulation,
  type LoadedSimulation,
} from './simulation-api';
import type { SimulationQuery } from './simulation-form';

type Run = { query: SimulationQuery };
type Result = { run: Run; loaded: LoadedSimulation | null; error: RateSimulationApiError | null };

/**
 * One simulation at a time (D17): each run is a new object; starting one aborts the previous
 * request and drops its answer, so the result shown always belongs to the last run. Mount with
 * `key={token}`; `owner` is the token AND shop the screen mounted for (FEAT-CLP-01 D22).
 */
export function useRateSimulation(
  owner: SessionOwner | null,
  initial: SimulationQuery | null,
  onSessionInvalid: (correlationId: string) => void
) {
  const [run, setRun] = useState<Run | null>(() => (initial ? { query: initial } : null));
  const [result, setResult] = useState<Result | null>(null);
  const sessionInvalid = useRef(onSessionInvalid);
  useEffect(() => {
    sessionInvalid.current = onSessionInvalid;
  }, [onSessionInvalid]);

  useEffect(() => {
    if (!run) return;
    const abort = new AbortController();
    fetchRateSimulation(owner, run.query, abort.signal).then(
      (loaded) => {
        if (!abort.signal.aborted) setResult({ run, loaded, error: null });
      },
      (caught: unknown) => {
        if (abort.signal.aborted) return;
        const error =
          caught instanceof RateSimulationApiError
            ? caught
            : new RateSimulationApiError('unavailable', clientRequestId());
        setResult({ run, loaded: null, error });
        if (error.kind === 'session') sessionInvalid.current(error.correlationId);
      }
    );
    return () => abort.abort();
  }, [owner, run]);

  const simulate = useCallback((query: SimulationQuery) => setRun({ query }), []);
  const retry = useCallback(() => setRun((previous) => (previous ? { ...previous } : null)), []);

  const current = run && result?.run === run ? result : null;
  return {
    simulate,
    retry,
    started: run !== null,
    loading: run !== null && current === null,
    loaded: current?.loaded ?? null,
    error: current?.error ?? null,
  };
}
