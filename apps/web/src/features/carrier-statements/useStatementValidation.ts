'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { screenOwner } from '../claim-policies/session-request';
import { loadValidation, type ValidationOutcome } from './validation-api';

/**
 * The validation read of one import on the card (D14): once on mount and again on `reload`. Leaving
 * the card or a newer read aborts the older one, whose answer is then never shown.
 */
export function useStatementValidation(token: string, importId: string) {
  const [outcome, setOutcome] = useState<ValidationOutcome | null>(null);
  const [loading, setLoading] = useState(true);
  const current = useRef<AbortController | null>(null);

  // Starts a read and aborts the older one. Sets state only when the answer arrives, so the mount
  // effect never sets state synchronously (`loading` starts true).
  const start = useCallback(() => {
    current.current?.abort();
    const controller = new AbortController();
    current.current = controller;
    void loadValidation(screenOwner(token), importId, controller.signal).then((next) => {
      if (controller.signal.aborted) return;
      setOutcome(next);
      setLoading(false);
    });
  }, [token, importId]);

  useEffect(() => {
    // Strict Mode can clean up and re-run the mount effect before the first request.
    let disposed = false;
    queueMicrotask(() => {
      if (!disposed) start();
    });
    return () => {
      disposed = true;
      current.current?.abort();
    };
  }, [start]);

  const reload = useCallback(() => {
    setLoading(true);
    start();
  }, [start]);

  return { outcome, loading, reload };
}
