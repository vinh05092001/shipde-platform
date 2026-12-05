'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { returnRefProblem, type EvidenceProblem } from './evidence-command';
import {
  DEFAULT_PAGE_SIZE,
  downloadReturnEvidence,
  EvidenceReadError,
  getReturnEvidenceMetadata,
  listReturnEvidence,
  saveEvidenceBlob,
  type ReturnEvidenceDetail,
  type ReturnEvidenceItem,
} from './evidence-read-api';

export interface EvidenceListState {
  loading: boolean;
  items: ReturnEvidenceItem[];
  total: number;
  page: number;
  pageSize: number;
  correlationId: string | null;
  error: EvidenceReadError | null;
}

export interface EvidenceDetailState {
  selectedId: string | null;
  loading: boolean;
  data: ReturnEvidenceDetail | null;
  error: EvidenceReadError | null;
}

export interface EvidenceDownloadDone {
  attachmentId: string;
  fileName: string;
  size: number;
  correlationId: string;
}

export interface EvidenceDownloadState {
  downloadingId: string | null;
  done: EvidenceDownloadDone | null;
  error: { attachmentId: string; error: EvidenceReadError } | null;
}

function liveToken(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return localStorage.getItem('shipde_token');
  } catch {
    return null;
  }
}

export function useReturnEvidenceRead(token: string, onSignedOut: () => void) {
  const [filterInput, setFilterInput] = useState('');
  const [appliedFilter, setAppliedFilter] = useState('');
  const [filterProblem, setFilterProblem] = useState<EvidenceProblem | null>(null);
  const [page, setPage] = useState(1);
  const [reloadNonce, setReloadNonce] = useState(0);

  const [list, setList] = useState<EvidenceListState>({
    loading: true,
    items: [],
    total: 0,
    page: 1,
    pageSize: DEFAULT_PAGE_SIZE,
    correlationId: null,
    error: null,
  });

  const [detail, setDetail] = useState<EvidenceDetailState>({
    selectedId: null,
    loading: false,
    data: null,
    error: null,
  });

  const [download, setDownload] = useState<EvidenceDownloadState>({
    downloadingId: null,
    done: null,
    error: null,
  });

  const mountedRef = useRef(true);
  const listAbortRef = useRef<AbortController | null>(null);
  const detailAbortRef = useRef<AbortController | null>(null);
  const downloadAbortRef = useRef<AbortController | null>(null);
  const listSeqRef = useRef(0);
  const detailSeqRef = useRef(0);
  const downloadSeqRef = useRef(0);
  const pendingRevokersRef = useRef<Set<() => void>>(new Set());

  const revokeAllBlobs = useCallback(() => {
    for (const revoke of pendingRevokersRef.current) {
      revoke();
    }
    pendingRevokersRef.current.clear();
  }, []);

  const abortDetail = useCallback(() => {
    detailSeqRef.current += 1;
    detailAbortRef.current?.abort();
    detailAbortRef.current = null;
  }, []);

  const abortDownload = useCallback(() => {
    downloadSeqRef.current += 1;
    downloadAbortRef.current?.abort();
    downloadAbortRef.current = null;
  }, []);

  const abortAll = useCallback(() => {
    listSeqRef.current += 1;
    listAbortRef.current?.abort();
    listAbortRef.current = null;
    abortDetail();
    abortDownload();
    revokeAllBlobs();
  }, [abortDetail, abortDownload, revokeAllBlobs]);

  const isSessionLive = useCallback(() => mountedRef.current && liveToken() === token, [token]);

  // Abort everything immediately if the tab's session ends or switches in storage or on unmount.
  useEffect(() => {
    mountedRef.current = true;
    const onSessionCheck = () => {
      if (liveToken() !== token) abortAll();
    };
    const timer = window.setInterval(onSessionCheck, 200);
    window.addEventListener('storage', onSessionCheck);
    return () => {
      mountedRef.current = false;
      window.clearInterval(timer);
      window.removeEventListener('storage', onSessionCheck);
      abortAll();
    };
  }, [token, abortAll]);

  // Fetch paginated RETURN list whenever filter, page, or reload changes.
  useEffect(() => {
    listSeqRef.current += 1;
    const seq = listSeqRef.current;
    listAbortRef.current?.abort();
    const ctl = new AbortController();
    listAbortRef.current = ctl;

    abortDetail();
    abortDownload();

    const isCurrent = () => !ctl.signal.aborted && listSeqRef.current === seq && isSessionLive();

    listReturnEvidence(
      token,
      { entityId: appliedFilter || undefined, page, pageSize: DEFAULT_PAGE_SIZE },
      ctl.signal
    ).then(
      (result) => {
        if (!isCurrent()) return;
        setList({
          loading: false,
          items: result.items,
          total: result.total,
          page: result.page,
          pageSize: result.pageSize,
          correlationId: result.correlationId,
          error: null,
        });
      },
      (caught: unknown) => {
        if (!isCurrent()) return;
        const error =
          caught instanceof EvidenceReadError
            ? caught
            : new EvidenceReadError('unavailable', 'web-list-error');
        if (error.kind === 'unauthenticated') {
          abortAll();
          onSignedOut();
          return;
        }
        setList({
          loading: false,
          items: [],
          total: 0,
          page,
          pageSize: DEFAULT_PAGE_SIZE,
          correlationId: null,
          error,
        });
      }
    );

    return () => {
      ctl.abort();
      if (listAbortRef.current === ctl) listAbortRef.current = null;
    };
  }, [
    token,
    appliedFilter,
    page,
    reloadNonce,
    abortAll,
    abortDetail,
    abortDownload,
    isSessionLive,
    onSignedOut,
  ]);

  const beginListTransition = useCallback(
    (nextPage: number) => {
      abortDetail();
      abortDownload();
      setDetail({ selectedId: null, loading: false, data: null, error: null });
      setDownload({ downloadingId: null, done: null, error: null });
      setList((prev) => ({
        ...prev,
        loading: true,
        page: nextPage,
        pageSize: DEFAULT_PAGE_SIZE,
        error: null,
      }));
    },
    [abortDetail, abortDownload]
  );

  const applyFilter = useCallback(
    (rawValue?: string) => {
      const value = (rawValue ?? filterInput).trim();
      if (value.length > 0) {
        const problem = returnRefProblem(value);
        if (problem) {
          setFilterProblem(problem);
          return;
        }
      }
      setFilterProblem(null);
      setFilterInput(value);
      beginListTransition(1);
      setPage(1);
      if (value === appliedFilter && page === 1) {
        setReloadNonce((n) => n + 1);
      } else {
        setAppliedFilter(value);
      }
    },
    [filterInput, appliedFilter, page, beginListTransition]
  );

  const clearFilter = useCallback(() => {
    setFilterInput('');
    setFilterProblem(null);
    beginListTransition(1);
    setPage(1);
    if (appliedFilter === '' && page === 1) {
      setReloadNonce((n) => n + 1);
    } else {
      setAppliedFilter('');
    }
  }, [appliedFilter, page, beginListTransition]);

  const reload = useCallback(() => {
    beginListTransition(page);
    setReloadNonce((n) => n + 1);
  }, [page, beginListTransition]);

  const goToPage = useCallback(
    (nextPage: number) => {
      if (!Number.isSafeInteger(nextPage) || nextPage < 1) return;
      beginListTransition(nextPage);
      setPage(nextPage);
    },
    [beginListTransition]
  );

  const inspect = useCallback(
    (item: ReturnEvidenceItem) => {
      detailSeqRef.current += 1;
      const seq = detailSeqRef.current;
      detailAbortRef.current?.abort();
      const ctl = new AbortController();
      detailAbortRef.current = ctl;

      setDetail({ selectedId: item.id, loading: true, data: null, error: null });

      const isCurrent = () =>
        !ctl.signal.aborted && detailSeqRef.current === seq && isSessionLive();

      getReturnEvidenceMetadata(token, item.id, ctl.signal).then(
        (result) => {
          if (!isCurrent()) return;
          setDetail({ selectedId: item.id, loading: false, data: result, error: null });
        },
        (caught: unknown) => {
          if (!isCurrent()) return;
          const error =
            caught instanceof EvidenceReadError
              ? caught
              : new EvidenceReadError('unavailable', 'web-detail-error');
          if (error.kind === 'unauthenticated') {
            abortAll();
            onSignedOut();
            return;
          }
          setDetail({ selectedId: item.id, loading: false, data: null, error });
        }
      );
    },
    [token, abortAll, isSessionLive, onSignedOut]
  );

  const closeDetail = useCallback(() => {
    abortDetail();
    setDetail({ selectedId: null, loading: false, data: null, error: null });
  }, [abortDetail]);

  const startDownload = useCallback(
    (item: ReturnEvidenceItem) => {
      downloadSeqRef.current += 1;
      const seq = downloadSeqRef.current;
      downloadAbortRef.current?.abort();
      const ctl = new AbortController();
      downloadAbortRef.current = ctl;

      setDownload({ downloadingId: item.id, done: null, error: null });

      const isCurrent = () =>
        !ctl.signal.aborted && downloadSeqRef.current === seq && isSessionLive();

      downloadReturnEvidence(token, item, ctl.signal).then(
        (result) => {
          if (!isCurrent()) return;
          const revoke = saveEvidenceBlob(result.blob, result.fileName);
          pendingRevokersRef.current.add(revoke);
          window.setTimeout(() => {
            revoke();
            pendingRevokersRef.current.delete(revoke);
          }, 0);
          setDownload({
            downloadingId: null,
            done: {
              attachmentId: item.id,
              fileName: result.fileName,
              size: result.size,
              correlationId: result.correlationId,
            },
            error: null,
          });
        },
        (caught: unknown) => {
          if (!isCurrent()) return;
          const error =
            caught instanceof EvidenceReadError
              ? caught
              : new EvidenceReadError('unavailable', 'web-download-error');
          if (error.kind === 'unauthenticated') {
            abortAll();
            onSignedOut();
            return;
          }
          setDownload({
            downloadingId: null,
            done: null,
            error: { attachmentId: item.id, error },
          });
        }
      );
    },
    [token, abortAll, isSessionLive, onSignedOut]
  );

  const dismissDownload = useCallback(() => {
    setDownload((prev) => ({ ...prev, done: null, error: null }));
  }, []);

  return {
    filterInput,
    setFilterInput,
    appliedFilter,
    filterProblem,
    applyFilter,
    clearFilter,
    list,
    reload,
    goToPage,
    detail,
    inspect,
    closeDetail,
    download,
    startDownload,
    dismissDownload,
  };
}
