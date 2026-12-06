'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CarrierStatementImport, SettlementPeriod } from '@shipde/contracts';
import { clientRequestId } from '../claim-policies/claim-policies-api';
import { ownerChangeIn, screenOwner } from '../claim-policies/session-request';
import {
  loadAccountPeriods,
  promoteStatement,
  type PeriodListOutcome,
  type PromotionOutcome,
} from './promotion-api';
import { formatPeriodRange } from './promotion-labels';
import { isAccountId } from './statement-file';

function mergePeriods(
  prev: readonly SettlementPeriod[],
  next: readonly SettlementPeriod[]
): SettlementPeriod[] {
  const seen = new Set(prev.map((p) => p.id.toLowerCase()));
  const out = [...prev];
  for (const item of next) {
    const key = item.id.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(item);
    }
  }
  return out;
}

/**
 * FEAT-IMP-04 Slice B3 (D39–D44): session-bound, generation-scoped promotion state for one exact
 * `(statement.id, statement.revision)`. Loads GET /audit-periods on demand when the operator opens
 * the confirmation dialog (never on mount), resets confirmation on period change, aborts stale
 * requests on unmount/reload/cross-tab session switch, and never auto-retries writes.
 */
export function useStatementPromotion(token: string, statement: CarrierStatementImport) {
  const isStaged = statement.status === 'STAGED';
  const [dialogOpen, setDialogOpen] = useState(false);
  const [periodsLoading, setPeriodsLoading] = useState(false);
  const [periodsOutcome, setPeriodsOutcome] = useState<PeriodListOutcome | null>(null);
  const [loadedPeriods, setLoadedPeriods] = useState<readonly SettlementPeriod[]>([]);
  const [periodPage, setPeriodPage] = useState(1);
  const [hasMorePeriods, setHasMorePeriods] = useState(false);

  const [selectedPeriodId, setSelectedPeriodId] = useState('');
  const [manualPeriodId, setManualPeriodId] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [missingPeriod, setMissingPeriod] = useState(false);
  const [missingConfirm, setMissingConfirm] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [promotionOutcome, setPromotionOutcome] = useState<PromotionOutcome | null>(null);
  const [frozenPeriodId, setFrozenPeriodId] = useState<string | null>(null);
  const [promotedPeriodRange, setPromotedPeriodRange] = useState<string | null>(null);

  const periodGenRef = useRef(0);
  const periodAbortRef = useRef<AbortController | null>(null);
  const promoteGenRef = useRef(0);
  const promoteAbortRef = useRef<AbortController | null>(null);

  const cancelPeriodRead = useCallback(() => {
    periodGenRef.current += 1;
    periodAbortRef.current?.abort();
    periodAbortRef.current = null;
  }, []);

  const cancelPromote = useCallback(() => {
    promoteGenRef.current += 1;
    promoteAbortRef.current?.abort();
    promoteAbortRef.current = null;
  }, []);

  useEffect(
    () => () => {
      cancelPeriodRead();
      cancelPromote();
    },
    [cancelPeriodRead, cancelPromote]
  );

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onStorage = (event: Event) => {
      if (!ownerChangeIn(event)) return;
      cancelPeriodRead();
      cancelPromote();
      const correlationId = clientRequestId();
      setPeriodsLoading(false);
      setSubmitting(false);
      setFrozenPeriodId(null);
      setPeriodsOutcome({ kind: 'replaced', correlationId });
      setPromotionOutcome({ kind: 'replaced', correlationId });
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [cancelPeriodRead, cancelPromote]);

  const openPeriods = useMemo(
    () => loadedPeriods.filter((p) => p.status === 'OPEN'),
    [loadedPeriods]
  );
  const closedPeriodsCount = useMemo(
    () => loadedPeriods.filter((p) => p.status === 'CLOSED').length,
    [loadedPeriods]
  );

  const fetchPeriodsPage = useCallback(
    (page: number, append: boolean) => {
      if (!isStaged) return;
      cancelPeriodRead();
      const myGen = periodGenRef.current;
      const controller = new AbortController();
      periodAbortRef.current = controller;
      setPeriodsLoading(true);
      if (!append) {
        setPeriodsOutcome(null);
      }

      void loadAccountPeriods(
        screenOwner(token),
        statement.carrier_account_id,
        page,
        controller.signal
      ).then((next) => {
        if (controller.signal.aborted || myGen !== periodGenRef.current) return;
        setPeriodsLoading(false);
        setPeriodsOutcome(next);
        if (next.kind === 'loaded') {
          setPeriodPage(next.page);
          setHasMorePeriods(next.hasMore);
          setLoadedPeriods((prev) => {
            const combined = append ? mergePeriods(prev, next.periods) : [...next.periods];
            setSelectedPeriodId((current) => {
              if (!current) return '';
              const stillOpen = combined.some(
                (p) => p.status === 'OPEN' && p.id.toLowerCase() === current.toLowerCase()
              );
              if (!stillOpen) {
                setConfirmed(false);
                return '';
              }
              return current;
            });
            return combined;
          });
        } else if (!append) {
          setLoadedPeriods([]);
          setHasMorePeriods(false);
          setSelectedPeriodId('');
          setConfirmed(false);
        }
      });
    },
    [cancelPeriodRead, isStaged, statement.carrier_account_id, token]
  );

  const promotionLocked =
    promotionOutcome?.kind === 'forbidden' ||
    promotionOutcome?.kind === 'not-found' ||
    promotionOutcome?.kind === 'session' ||
    promotionOutcome?.kind === 'replaced' ||
    promotionOutcome?.kind === 'promoted';

  const openDialog = useCallback(() => {
    if (!isStaged || promotionLocked) return;
    setDialogOpen(true);
    setMissingPeriod(false);
    setMissingConfirm(false);
    setConfirmed(false);
    if (
      periodsOutcome === null ||
      (periodsOutcome.kind !== 'loaded' &&
        periodsOutcome.kind !== 'forbidden' &&
        periodsOutcome.kind !== 'replaced')
    ) {
      fetchPeriodsPage(1, false);
    }
  }, [fetchPeriodsPage, isStaged, periodsOutcome, promotionLocked]);

  const closeDialog = useCallback(() => {
    if (submitting) return;
    cancelPeriodRead();
    setPeriodsLoading(false);
    setDialogOpen(false);
    setConfirmed(false);
    setMissingPeriod(false);
    setMissingConfirm(false);
  }, [cancelPeriodRead, submitting]);

  const reloadPeriods = useCallback(() => {
    if (submitting || promotionLocked) return;
    setMissingPeriod(false);
    setConfirmed(false);
    fetchPeriodsPage(1, false);
  }, [fetchPeriodsPage, promotionLocked, submitting]);

  const loadMorePeriods = useCallback(() => {
    if (periodsLoading || !hasMorePeriods || submitting) return;
    fetchPeriodsPage(periodPage + 1, true);
  }, [fetchPeriodsPage, hasMorePeriods, periodPage, periodsLoading, submitting]);

  const selectPeriod = useCallback((periodId: string) => {
    setSelectedPeriodId(periodId);
    setConfirmed(false);
    setMissingPeriod(false);
    setMissingConfirm(false);
    setFrozenPeriodId(null);
    setPromotionOutcome((prev) =>
      prev &&
      (prev.kind === 'conflict' || prev.kind === 'invalid' || prev.kind === 'identity-mismatch')
        ? null
        : prev
    );
  }, []);

  const changeManualPeriod = useCallback((value: string) => {
    setManualPeriodId(value);
    setConfirmed(false);
    setMissingPeriod(false);
    setMissingConfirm(false);
    setFrozenPeriodId(null);
    setPromotionOutcome((prev) =>
      prev &&
      (prev.kind === 'conflict' || prev.kind === 'invalid' || prev.kind === 'identity-mismatch')
        ? null
        : prev
    );
  }, []);

  const setConfirmChecked = useCallback((checked: boolean) => {
    setConfirmed(checked);
    if (checked) setMissingConfirm(false);
  }, []);

  const cancelUnknownRetry = useCallback(() => {
    if (submitting) return;
    setFrozenPeriodId(null);
    setConfirmed(false);
    setPromotionOutcome(null);
  }, [submitting]);

  const manualMode = periodsOutcome?.kind === 'forbidden';
  const activePeriodId = frozenPeriodId
    ? frozenPeriodId
    : manualMode
      ? manualPeriodId.trim().toLowerCase()
      : selectedPeriodId.trim().toLowerCase();

  const selectedPeriod = useMemo(
    () => openPeriods.find((p) => p.id.toLowerCase() === activePeriodId.toLowerCase()) ?? null,
    [activePeriodId, openPeriods]
  );

  const periodReady =
    frozenPeriodId !== null
      ? isAccountId(frozenPeriodId)
      : manualMode
        ? isAccountId(manualPeriodId)
        : selectedPeriod !== null;

  const submitPromotion = useCallback(() => {
    if (!isStaged || submitting || promotionLocked) return;
    if (periodsOutcome?.kind === 'replaced') return;

    const targetPeriodId = frozenPeriodId ?? activePeriodId;
    if (!targetPeriodId || !periodReady) {
      setMissingPeriod(true);
      return;
    }
    const isManualRetry = frozenPeriodId !== null && promotionOutcome?.kind === 'unknown';
    if (!isManualRetry && !confirmed) {
      setMissingConfirm(true);
      return;
    }

    setMissingPeriod(false);
    setMissingConfirm(false);
    cancelPromote();
    const myGen = promoteGenRef.current;
    const controller = new AbortController();
    promoteAbortRef.current = controller;
    setSubmitting(true);
    setPromotionOutcome(null);

    const rangeSnapshot = selectedPeriod ? formatPeriodRange(selectedPeriod) : null;

    void promoteStatement(
      screenOwner(token),
      {
        importId: statement.id,
        revision: statement.revision,
        periodId: targetPeriodId,
      },
      controller.signal
    ).then((next) => {
      if (controller.signal.aborted || myGen !== promoteGenRef.current) return;
      setSubmitting(false);
      setPromotionOutcome(next);

      if (next.kind === 'promoted') {
        setFrozenPeriodId(null);
        setPromotedPeriodRange(rangeSnapshot);
        setDialogOpen(false);
        return;
      }

      if (next.kind === 'unknown') {
        setFrozenPeriodId(targetPeriodId);
        return;
      }

      setFrozenPeriodId(null);
      setConfirmed(false);

      if (next.kind === 'conflict' && next.conflictCode === 'PERIOD_CLOSED') {
        setSelectedPeriodId('');
        if (!manualMode) {
          fetchPeriodsPage(1, false);
        }
      }
    });
  }, [
    activePeriodId,
    cancelPromote,
    confirmed,
    fetchPeriodsPage,
    frozenPeriodId,
    isStaged,
    manualMode,
    periodReady,
    periodsOutcome?.kind,
    promotionLocked,
    promotionOutcome?.kind,
    selectedPeriod,
    statement.id,
    statement.revision,
    submitting,
    token,
  ]);

  return {
    isStaged,
    dialogOpen,
    periodsLoading,
    periodsOutcome,
    openPeriods,
    closedPeriodsCount,
    hasMorePeriods,
    manualMode,
    selectedPeriodId,
    manualPeriodId,
    selectedPeriod,
    activePeriodId,
    periodReady,
    confirmed,
    missingPeriod,
    missingConfirm,
    submitting,
    promotionOutcome,
    frozenPeriodId,
    promotedPeriodRange,
    promotionLocked,
    openDialog,
    closeDialog,
    reloadPeriods,
    loadMorePeriods,
    selectPeriod,
    changeManualPeriod,
    setConfirmChecked,
    cancelUnknownRetry,
    submitPromotion,
  };
}
