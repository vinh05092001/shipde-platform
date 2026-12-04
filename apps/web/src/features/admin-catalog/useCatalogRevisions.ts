'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { storedToken } from '@/features/admin-jobs/outbox-api';
import { CatalogApiError, fetchCatalogRevisions, type CatalogRevisionList } from './catalog-api';

type Read = { id: number };
type Result = { read: Read; list: CatalogRevisionList | null; error: CatalogApiError | null };

/**
 * D13: server state for the revision inventory. Every reload is a new read object: the previous
 * request is aborted and its answer dropped. A 401 or 403 is applied even when it belongs to a
 * superseded read, and every answer is ignored once the stored session is no longer the one that
 * asked. Once access is denied no answer is applied (not even a 200 already in flight) until
 * `recheck` sends a fresh read. Mount with `key={token}` so another session starts empty.
 */
export function useCatalogRevisions(token: string, onSessionInvalid: () => void) {
  const [read, setRead] = useState<Read>({ id: 0 });
  const [result, setResult] = useState<Result | null>(null);
  const [denied, setDenied] = useState<CatalogApiError | null>(null);
  /** Set synchronously with a denial; `epoch` moves on every denial and recheck. */
  const locked = useRef(false);
  const epoch = useRef(0);
  const sessionInvalid = useRef(onSessionInvalid);
  useEffect(() => {
    sessionInvalid.current = onSessionInvalid;
  }, [onSessionInvalid]);

  useEffect(() => {
    const abort = new AbortController();
    const started = epoch.current;
    const mine = () => storedToken() === token;
    const open = () => !abort.signal.aborted && !locked.current && epoch.current === started;
    fetchCatalogRevisions(token, abort.signal).then(
      (list) => {
        if (open() && mine()) setResult({ read, list, error: null });
      },
      (caught: unknown) => {
        if (!mine()) return;
        const error = caught instanceof CatalogApiError ? caught : null;
        if (error?.kind === 'session' || error?.kind === 'forbidden') {
          // Access is gone: no catalog data may stay visible, whichever read learned it.
          locked.current = true;
          epoch.current += 1;
          setDenied(error);
          setResult(null);
          if (error.kind === 'session') sessionInvalid.current();
          return;
        }
        if (!open()) return;
        setResult({ read, list: null, error: error ?? new CatalogApiError('unavailable') });
      }
    );
    return () => abort.abort();
  }, [token, read]);

  const current = result?.read === read ? result : null;
  const reload = useCallback(() => setRead((prev) => ({ id: prev.id + 1 })), []);
  const recheck = useCallback(() => {
    // Reads from before the recheck are outside the new epoch; only the fresh read applies.
    epoch.current += 1;
    locked.current = false;
    setDenied(null);
    setRead((prev) => ({ id: prev.id + 1 }));
  }, []);

  return {
    denied,
    loading: denied === null && current === null,
    data: denied ? null : (current?.list ?? null),
    error: denied ? null : (current?.error ?? null),
    reload,
    recheck,
  };
}
