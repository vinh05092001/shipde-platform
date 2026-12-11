'use client';

import { readBrowserSession } from '@/lib/session-transport';
import { useCallback, useEffect, useRef, useState } from 'react';
import { returnRefProblem, type EvidenceProblem } from './evidence-command';
import {
  bulkDeleteReturnEvidence,
  deleteReturnEvidence,
  EvidenceDeleteError,
  pruneSelectionToPage,
  requiresReconciliation,
  retainApplicableFailedSelection,
  toggleAllPageSelection,
  togglePageSelection,
  type BulkDeleteErrorCode,
  type BulkDeleteItemOutcome,
} from './evidence-delete-api';
import type { DeleteConfirmationTarget } from './EvidenceDeleteDialog';
import {
  DEFAULT_PAGE_SIZE,
  downloadReturnEvidence,
  EvidenceReadError,
  getReturnEvidenceMetadata,
  listReturnEvidence,
  quarantineReturnEvidence,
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

export interface BulkDeleteFailedDetail {
  id: string;
  fileName: string;
  errorCode: BulkDeleteErrorCode;
  retryable: boolean;
}

export type EvidenceDeleteOutcome =
  | { kind: 'quarantine'; fileName: string; error: EvidenceReadError | null; correlationId: string }
  | {
      kind: 'single_deleted';
      fileName: string;
      correlationId: string;
    }
  | {
      kind: 'single_error';
      fileName: string;
      error: EvidenceDeleteError;
    }
  | {
      kind: 'bulk_result';
      totalRequested: number;
      succeededCount: number;
      failedItems: BulkDeleteFailedDetail[];
      retainedCount: number;
      correlationId: string;
    }
  | {
      kind: 'bulk_error';
      requestedCount: number;
      error: EvidenceDeleteError;
    }
  | {
      kind: 'reconciled';
      correlationId: string;
    };

export interface ReconciliationLock {
  mode: 'single' | 'bulk';
  count: number;
  fileNames: string[];
  correlationId: string;
}

export interface EvidenceDeleteState {
  confirming: DeleteConfirmationTarget | { mode: 'quarantine'; items: [ReturnEvidenceItem] } | null;
  deleting: boolean;
  outcome: EvidenceDeleteOutcome | null;
  reconciliationRequired: ReconciliationLock | null;
  feedbackFocusNonce: number;
}

type PendingSelectionPlan =
  | {
      kind: 'retain_failed';
      results: BulkDeleteItemOutcome[];
      correlationId: string;
    }
  | {
      kind: 'drop_id';
      id: string;
    };

/** Address parameter that keeps the applied list filter across reload, Back and Forward. */
export const EVIDENCE_FILTER_PARAM = 'return_ref';

/** Reads the applied filter from the address; an invalid code falls back to the full list. */
export function readEvidenceFilter(search: string): string {
  const value = (new URLSearchParams(search).get(EVIDENCE_FILTER_PARAM) ?? '').trim();
  return value && !returnRefProblem(value) ? value : '';
}

/** Records an applied filter as one history entry, keeping every unrelated parameter. */
function recordEvidenceFilter(value: string) {
  const url = new URL(window.location.href);
  if (value) url.searchParams.set(EVIDENCE_FILTER_PARAM, value);
  else url.searchParams.delete(EVIDENCE_FILTER_PARAM);
  if (url.href !== window.location.href) window.history.pushState(null, '', url);
}

function liveToken(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return readBrowserSession();
  } catch {
    return null;
  }
}

export function useReturnEvidenceRead(
  token: string,
  onSignedOut: () => void,
  canQuarantine: boolean
) {
  // The list mounts only in the browser, after the access check, so the address is final here.
  const [filterInput, setFilterInput] = useState(() =>
    typeof window === 'undefined' ? '' : readEvidenceFilter(window.location.search)
  );
  const [appliedFilter, setAppliedFilter] = useState(filterInput);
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

  const [quarantineForbidden, setQuarantineForbidden] = useState(false);
  const [deniedIds, setDeniedIds] = useState<string[]>([]);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [deleteState, setDeleteState] = useState<EvidenceDeleteState>({
    confirming: null,
    deleting: false,
    outcome: null,
    reconciliationRequired: null,
    feedbackFocusNonce: 0,
  });

  const mountedRef = useRef(true);
  const listAbortRef = useRef<AbortController | null>(null);
  const detailAbortRef = useRef<AbortController | null>(null);
  const downloadAbortRef = useRef<AbortController | null>(null);
  const deleteAbortRef = useRef<AbortController | null>(null);
  const listSeqRef = useRef(0);
  const detailSeqRef = useRef(0);
  const downloadSeqRef = useRef(0);
  const deleteSeqRef = useRef(0);
  const mutatingRef = useRef(false);
  const reconciliationRef = useRef<ReconciliationLock | null>(null);
  const pendingSelectionPlanRef = useRef<PendingSelectionPlan | null>(null);
  const listItemsRef = useRef<ReturnEvidenceItem[]>([]);
  const pendingRevokersRef = useRef<Set<() => void>>(new Set());

  useEffect(() => {
    listItemsRef.current = list.items;
  }, [list.items]);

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

  const abortDelete = useCallback(() => {
    deleteSeqRef.current += 1;
    deleteAbortRef.current?.abort();
    deleteAbortRef.current = null;
    mutatingRef.current = false;
  }, []);

  const abortAll = useCallback(() => {
    listSeqRef.current += 1;
    listAbortRef.current?.abort();
    listAbortRef.current = null;
    abortDetail();
    abortDownload();
    abortDelete();
    pendingSelectionPlanRef.current = null;
    revokeAllBlobs();
  }, [abortDetail, abortDownload, abortDelete, revokeAllBlobs]);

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

        // If deletions emptied a trailing page while earlier pages still exist, step back cleanly.
        if (result.items.length === 0 && result.total > 0 && result.page > 1) {
          const lastValidPage = Math.max(1, Math.ceil(result.total / result.pageSize));
          setList((prev) => ({
            ...prev,
            loading: true,
            page: lastValidPage,
            pageSize: DEFAULT_PAGE_SIZE,
            error: null,
          }));
          setPage(lastValidPage);
          return;
        }

        listItemsRef.current = result.items;
        setList({
          loading: false,
          items: result.items,
          total: result.total,
          page: result.page,
          pageSize: result.pageSize,
          correlationId: result.correlationId,
          error: null,
        });

        if (reconciliationRef.current !== null) {
          reconciliationRef.current = null;
          pendingSelectionPlanRef.current = null;
          setSelectedIds([]);
          setDeleteState((prev) => ({
            ...prev,
            confirming: null,
            reconciliationRequired: null,
            outcome: { kind: 'reconciled', correlationId: result.correlationId },
            feedbackFocusNonce: prev.feedbackFocusNonce + 1,
          }));
          return;
        }

        const plan = pendingSelectionPlanRef.current;
        pendingSelectionPlanRef.current = null;
        if (plan?.kind === 'retain_failed') {
          const retained = retainApplicableFailedSelection(plan.results, result.items);
          setSelectedIds(retained);
          setDeleteState((prev) => {
            if (
              prev.outcome?.kind === 'bulk_result' &&
              prev.outcome.correlationId === plan.correlationId
            ) {
              return {
                ...prev,
                outcome: { ...prev.outcome, retainedCount: retained.length },
              };
            }
            return prev;
          });
        } else if (plan?.kind === 'drop_id') {
          setSelectedIds((prev) =>
            pruneSelectionToPage(
              prev.filter((id) => id !== plan.id),
              result.items
            )
          );
        } else {
          setSelectedIds([]);
        }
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
        pendingSelectionPlanRef.current = null;
        listItemsRef.current = [];
        setSelectedIds([]);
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
    (nextPage: number, options: { preserveDeleteOutcome?: boolean } = {}) => {
      abortDetail();
      abortDownload();
      setDetail({ selectedId: null, loading: false, data: null, error: null });
      setDownload({ downloadingId: null, done: null, error: null });
      if (!options.preserveDeleteOutcome) {
        abortDelete();
        pendingSelectionPlanRef.current = null;
        listItemsRef.current = [];
        setSelectedIds([]);
        setDeleteState((prev) => ({
          ...prev,
          confirming: null,
          deleting: false,
          outcome: null,
        }));
      }
      setList((prev) => ({
        ...prev,
        loading: true,
        page: nextPage,
        pageSize: DEFAULT_PAGE_SIZE,
        error: null,
      }));
    },
    [abortDetail, abortDownload, abortDelete]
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
      recordEvidenceFilter(value);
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
    recordEvidenceFilter('');
    beginListTransition(1);
    setPage(1);
    if (appliedFilter === '' && page === 1) {
      setReloadNonce((n) => n + 1);
    } else {
      setAppliedFilter('');
    }
  }, [appliedFilter, page, beginListTransition]);

  // Browser Back and Forward restore the filter recorded in the address, from the first page.
  useEffect(() => {
    const restore = () => {
      const next = readEvidenceFilter(window.location.search);
      setFilterInput(next);
      setFilterProblem(null);
      if (next === appliedFilter) return;
      beginListTransition(1);
      setPage(1);
      setAppliedFilter(next);
    };
    window.addEventListener('popstate', restore);
    return () => window.removeEventListener('popstate', restore);
  }, [appliedFilter, beginListTransition]);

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
      if (mutatingRef.current) return;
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
          if (result.item.clearance === 'quarantined') {
            setList((prev) => ({
              ...prev,
              items: prev.items.map((row) => (row.id === item.id ? result.item : row)),
            }));
          }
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
      if (mutatingRef.current || item.clearance === 'quarantined') return;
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

  const toggleSelectItem = useCallback((id: string) => {
    if (mutatingRef.current || reconciliationRef.current !== null) return;
    setSelectedIds((prev) => togglePageSelection(prev, id, listItemsRef.current));
  }, []);

  const toggleSelectAllOnPage = useCallback(() => {
    if (mutatingRef.current || reconciliationRef.current !== null) return;
    setSelectedIds((prev) => toggleAllPageSelection(prev, listItemsRef.current));
  }, []);

  const clearSelection = useCallback(() => {
    if (mutatingRef.current) return;
    setSelectedIds([]);
  }, []);

  const requestSingleDelete = useCallback(
    (item: ReturnEvidenceItem) => {
      if (mutatingRef.current || list.loading || reconciliationRef.current !== null) return;
      if (!listItemsRef.current.some((row) => row.id === item.id)) return;
      setDeleteState((prev) => ({
        ...prev,
        confirming: { mode: 'single', items: [item] },
      }));
    },
    [list.loading]
  );

  const mayQuarantine = (item: ReturnEvidenceItem) =>
    canQuarantine &&
    !quarantineForbidden &&
    !deniedIds.includes(item.id) &&
    item.clearance !== 'quarantined';

  function requestQuarantine(item: ReturnEvidenceItem) {
    if (
      !isSessionLive() ||
      !mayQuarantine(item) ||
      mutatingRef.current ||
      list.loading ||
      reconciliationRef.current
    )
      return;
    if (!list.items.some((row) => row.id === item.id && mayQuarantine(row))) return;
    setDeleteState((prev) => ({ ...prev, confirming: { mode: 'quarantine', items: [item] } }));
  }

  const requestBulkDelete = useCallback(() => {
    if (mutatingRef.current || list.loading || reconciliationRef.current !== null) return;
    const validIds = new Set(pruneSelectionToPage(selectedIds, listItemsRef.current));
    const items = listItemsRef.current.filter((item) => validIds.has(item.id));
    if (items.length === 0) return;
    setDeleteState((prev) => ({
      ...prev,
      confirming: { mode: 'bulk', items },
    }));
  }, [list.loading, selectedIds]);

  const cancelDeleteConfirmation = useCallback(() => {
    if (mutatingRef.current) return;
    setDeleteState((prev) => ({ ...prev, confirming: null }));
  }, []);

  const dismissDeleteOutcome = useCallback(() => {
    setDeleteState((prev) => ({ ...prev, outcome: null }));
  }, []);

  const confirmDelete = useCallback(() => {
    const target = deleteState.confirming;
    if (!target || target.items.length === 0 || !isSessionLive()) return;
    if (mutatingRef.current || reconciliationRef.current !== null) return;

    mutatingRef.current = true;
    abortDownload();
    deleteSeqRef.current += 1;
    const seq = deleteSeqRef.current;
    deleteAbortRef.current?.abort();
    const ctl = new AbortController();
    deleteAbortRef.current = ctl;

    setDeleteState((prev) => ({
      ...prev,
      deleting: true,
      outcome: null,
    }));

    const isCurrent = () => !ctl.signal.aborted && deleteSeqRef.current === seq && isSessionLive();

    const triggerPostDeleteRefresh = () => {
      beginListTransition(page, { preserveDeleteOutcome: true });
      setReloadNonce((n) => n + 1);
    };

    if (target.mode === 'quarantine') {
      const item = target.items[0];
      const settle = (correlationId: string, error: EvidenceReadError | null) => {
        mutatingRef.current = false;
        setDeleteState((prev) => ({
          ...prev,
          confirming: null,
          deleting: false,
          outcome: { kind: 'quarantine', fileName: item.fileName, error, correlationId },
          feedbackFocusNonce: prev.feedbackFocusNonce + 1,
        }));
        triggerPostDeleteRefresh();
      };
      quarantineReturnEvidence(token, item.id, item.entityId, ctl.signal).then(
        (result) => {
          if (isCurrent()) settle(result.correlationId, null);
        },
        (caught: unknown) => {
          if (!isCurrent()) return;
          const error =
            caught instanceof EvidenceReadError
              ? caught
              : new EvidenceReadError('unavailable', 'web-quarantine-error');
          if (error.kind === 'unauthenticated') {
            abortAll();
            onSignedOut();
            return;
          }
          if (error.kind === 'forbidden') setQuarantineForbidden(true);
          if (error.kind === 'scope_forbidden') setDeniedIds((prev) => [...prev, item.id]);
          settle(error.correlationId, error);
        }
      );
      return;
    }

    if (target.mode === 'single') {
      const item = target.items[0];
      deleteReturnEvidence(token, item.id, true, ctl.signal).then(
        (result) => {
          if (!isCurrent()) return;
          mutatingRef.current = false;
          pendingSelectionPlanRef.current = { kind: 'drop_id', id: result.id };
          setSelectedIds((prev) => prev.filter((id) => id !== result.id));
          setDeleteState((prev) => ({
            ...prev,
            confirming: null,
            deleting: false,
            outcome: {
              kind: 'single_deleted',
              fileName: item.fileName,
              correlationId: result.correlationId,
            },
            feedbackFocusNonce: prev.feedbackFocusNonce + 1,
          }));
          triggerPostDeleteRefresh();
        },
        (caught: unknown) => {
          if (!isCurrent()) return;
          mutatingRef.current = false;
          const error =
            caught instanceof EvidenceDeleteError
              ? caught
              : new EvidenceDeleteError('unknown', 'web-delete-error');
          if (error.kind === 'unauthenticated') {
            abortAll();
            onSignedOut();
            return;
          }
          if (requiresReconciliation(error)) {
            const lock: ReconciliationLock = {
              mode: 'single',
              count: 1,
              fileNames: [item.fileName],
              correlationId: error.correlationId,
            };
            reconciliationRef.current = lock;
            setDeleteState((prev) => ({
              ...prev,
              confirming: null,
              deleting: false,
              outcome: null,
              reconciliationRequired: lock,
              feedbackFocusNonce: prev.feedbackFocusNonce + 1,
            }));
            return;
          }
          setDeleteState((prev) => ({
            ...prev,
            confirming: null,
            deleting: false,
            outcome: {
              kind: 'single_error',
              fileName: item.fileName,
              error,
            },
            feedbackFocusNonce: prev.feedbackFocusNonce + 1,
          }));
          if (
            error.kind === 'not_found' ||
            error.kind === 'delete_pending' ||
            error.kind === 'storage_unavailable' ||
            error.kind === 'scope_forbidden'
          ) {
            pendingSelectionPlanRef.current = { kind: 'drop_id', id: item.id };
            setSelectedIds((prev) => prev.filter((id) => id !== item.id));
            triggerPostDeleteRefresh();
          }
        }
      );
      return;
    }

    const targets = target.items;
    const targetIds = targets.map((item) => item.id);
    const fileNameById = new Map(targets.map((item) => [item.id, item.fileName]));

    bulkDeleteReturnEvidence(token, targetIds, true, ctl.signal).then(
      (report) => {
        if (!isCurrent()) return;
        mutatingRef.current = false;
        const failedItems: BulkDeleteFailedDetail[] = [];
        for (const entry of report.results) {
          if (entry.status === 'FAILED') {
            failedItems.push({
              id: entry.id,
              fileName: fileNameById.get(entry.id) ?? entry.id,
              errorCode: entry.errorCode,
              retryable: entry.retryable,
            });
          }
        }
        const immediateRetained = retainApplicableFailedSelection(
          report.results,
          listItemsRef.current
        );
        pendingSelectionPlanRef.current = {
          kind: 'retain_failed',
          results: report.results,
          correlationId: report.correlationId,
        };
        setSelectedIds(immediateRetained);
        setDeleteState((prev) => ({
          ...prev,
          confirming: null,
          deleting: false,
          outcome: {
            kind: 'bulk_result',
            totalRequested: targets.length,
            succeededCount: report.succeededIds.length,
            failedItems,
            retainedCount: immediateRetained.length,
            correlationId: report.correlationId,
          },
          feedbackFocusNonce: prev.feedbackFocusNonce + 1,
        }));
        triggerPostDeleteRefresh();
      },
      (caught: unknown) => {
        if (!isCurrent()) return;
        mutatingRef.current = false;
        const error =
          caught instanceof EvidenceDeleteError
            ? caught
            : new EvidenceDeleteError('unknown', 'web-bulk-delete-error');
        if (error.kind === 'unauthenticated') {
          abortAll();
          onSignedOut();
          return;
        }
        if (requiresReconciliation(error)) {
          const lock: ReconciliationLock = {
            mode: 'bulk',
            count: targets.length,
            fileNames: targets.map((item) => item.fileName),
            correlationId: error.correlationId,
          };
          reconciliationRef.current = lock;
          setDeleteState((prev) => ({
            ...prev,
            confirming: null,
            deleting: false,
            outcome: null,
            reconciliationRequired: lock,
            feedbackFocusNonce: prev.feedbackFocusNonce + 1,
          }));
          return;
        }
        if (error.kind === 'forbidden') {
          setSelectedIds([]);
        }
        setDeleteState((prev) => ({
          ...prev,
          confirming: null,
          deleting: false,
          outcome: {
            kind: 'bulk_error',
            requestedCount: targets.length,
            error,
          },
          feedbackFocusNonce: prev.feedbackFocusNonce + 1,
        }));
      }
    );
  }, [
    deleteState.confirming,
    token,
    page,
    abortAll,
    abortDownload,
    beginListTransition,
    isSessionLive,
    onSignedOut,
  ]);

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
    selectedIds,
    toggleSelectItem,
    toggleSelectAllOnPage,
    clearSelection,
    deleteState,
    requestSingleDelete,
    requestQuarantine,
    mayQuarantine,
    requestBulkDelete,
    cancelDeleteConfirmation,
    confirmDelete,
    dismissDeleteOutcome,
  };
}
